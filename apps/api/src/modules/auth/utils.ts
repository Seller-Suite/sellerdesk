import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from '@repo/contracts';
import type { AuthErrorCode } from '@repo/contracts';
import { users, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';

import { OAUTH_PROVIDER_IDS } from '../../constants';
import { RETRY_AFTER_HEADER } from '../../middleware/constants';
import type { SessionUserReader } from '../../middleware/types';
import {
  AUTH_CLIENT_IP_HEADER,
  AUTH_ERROR_STATUS,
  BETTER_AUTH_ERROR_CODES,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_USERNAME_PREFIX,
  DISABLED_AUTH_PATHS,
  FACEBOOK_PLACEHOLDER_EMAIL_DOMAIN,
  MAX_DISPLAY_NAME_LENGTH,
  USERNAME_PREFIX_LENGTH,
  USERNAME_SUFFIX_LENGTH,
} from './constants';
import type { AuthEnv, AuthResponseFlow, AuthSessionReader, EmailAccount } from './types';

/** Maps a Facebook profile to user fields, using an unguessable undeliverable placeholder email when Facebook returns none. */
export function mapFacebookProfileToUser(profile: { id: string; email?: string }) {
  const randomId = crypto.randomUUID().replaceAll('-', '');
  return {
    email: profile.email ?? `${profile.id}+${randomId}@${FACEBOOK_PLACEHOLDER_EMAIL_DOMAIN}`,
    emailVerified: false,
  };
}

/** Builds OAuth configuration and the public provider list for configured providers ready to sign in. */
export function resolveSocialProviders(env: AuthEnv) {
  const providers = OAUTH_PROVIDER_IDS.flatMap((provider) => {
    const prefix = provider.toUpperCase() as Uppercase<typeof provider>;
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    if (!clientId || !clientSecret) {
      return [];
    }

    // Verify Facebook addresses locally only when the seller asks to use one.
    // Facebook omits the email for phone-only accounts, so a placeholder keeps sign-in possible.
    return [
      [
        provider,
        provider === 'facebook'
          ? {
              clientId,
              clientSecret,
              requireEmailVerification: false,
              mapProfileToUser: mapFacebookProfileToUser,
            }
          : { clientId, clientSecret, requireEmailVerification: true },
      ],
    ] as const;
  });

  return {
    configuration: Object.fromEntries(providers),
    names: providers.map(([provider]) => provider),
  };
}

/** Replaces any caller-supplied internal IP header with the trusted address. */
export function withAuthClientIp(request: Request, address: string | undefined): Request {
  const headers = new Headers(request.headers);
  headers.delete(AUTH_CLIENT_IP_HEADER);
  if (address) {
    headers.set(AUTH_CLIENT_IP_HEADER, address);
  }
  return new Request(request, { headers });
}

/** Generates a username from the display name and a random suffix. */
export function generateUsername(name: string) {
  const prefix =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, USERNAME_PREFIX_LENGTH) || DEFAULT_USERNAME_PREFIX;
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, USERNAME_SUFFIX_LENGTH);
  return `${prefix}_${suffix}`;
}

/** Derives a display name from the part of the email before "@" when sign-in supplies none. */
export function deriveDisplayName(email: string) {
  const localPart = email.split('@')[0] ?? '';
  const name = localPart
    .replace(/[._+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
    .slice(0, MAX_DISPLAY_NAME_LENGTH);
  return name || DEFAULT_DISPLAY_NAME;
}

/** Creates a lookup that returns the verification state of the account using an email address, or null when none does. */
export function createEmailAccountLookup(db: Database) {
  return async (email: string): Promise<EmailAccount | null> => {
    const rows = await db
      .select({ emailVerified: users.emailVerified })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return rows[0] ?? null;
  };
}

/** Reports whether an endpoint path below the auth prefix is refused; encoding and repeated slashes are normalised first. */
export function isDisabledAuthPath(endpointPath: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(endpointPath);
  } catch {
    // A malformed escape cannot name a real endpoint, so it is refused with the disabled ones.
    return true;
  }
  const normalized = decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return DISABLED_AUTH_PATHS.includes(normalized) || normalized.startsWith('/reset-password/');
}

/** Builds the JSON error envelope for an auth error code, with its shared message and optional retry delay. */
export function authErrorResponse(
  code: AuthErrorCode,
  {
    retryAfterSeconds,
    status = AUTH_ERROR_STATUS[code],
  }: { retryAfterSeconds?: number; status?: number } = {}
) {
  return Response.json(
    {
      error: {
        code,
        message: AUTH_ERROR_MESSAGES[code],
        ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
      },
    },
    { status }
  );
}

/**
 * Rewrites a failed Better Auth response into a SellerDesk auth error; successful responses pass through unchanged.
 * Without a flow, a 429 is not remapped to a throttle code, so it reads as unknown with its own status.
 */
export async function normalizeAuthResponse(response: Response, flow?: AuthResponseFlow) {
  if (response.ok) {
    return response;
  }

  // Better Auth throttles by IP and path with a 429; on a known flow a send is a cooldown, anything else is an attempt limit.
  if (response.status === 429 && flow) {
    const code =
      flow === 'send-code' ? AUTH_ERROR_CODES.RESEND_TOO_SOON : AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS;
    return authErrorResponse(code, {
      retryAfterSeconds: parseRetryAfter(response.headers.get(RETRY_AFTER_HEADER)),
    });
  }

  const upstreamCode = await readUpstreamErrorCode(response);
  // Only codes listed in the map count, so inherited object keys such as "toString" never match.
  const mappedCode =
    upstreamCode !== undefined && Object.hasOwn(BETTER_AUTH_ERROR_CODES, upstreamCode)
      ? BETTER_AUTH_ERROR_CODES[upstreamCode]
      : undefined;
  const code = mappedCode ?? AUTH_ERROR_CODES.UNKNOWN;
  if (code === AUTH_ERROR_CODES.UNKNOWN) {
    // Unrecognised failures keep their HTTP status and never expose the upstream message.
    return authErrorResponse(code, {
      status:
        response.status >= 400 ? response.status : AUTH_ERROR_STATUS[AUTH_ERROR_CODES.UNKNOWN],
    });
  }
  return authErrorResponse(code);
}

/** Reads the error code from Better Auth's own flat JSON error body; non-JSON or unexpected bodies yield undefined. */
async function readUpstreamErrorCode(response: Response): Promise<string | undefined> {
  const body: unknown = await response.json().catch(() => null);
  return typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    typeof body.code === 'string'
    ? body.code
    : undefined;
}

/** Parses a whole-second Retry-After value; anything else is treated as no delay being known. */
function parseRetryAfter(value: string | null) {
  const seconds = Number(value);
  return value !== null && Number.isInteger(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * Builds a reader for the current signed-in user; it skips the cookie cache and never refreshes the session.
 * Social sign-in does not require a verified email, so only routes that opt in with requireVerifiedEmail (the admin routes) refuse an unverified user.
 */
export function createSessionUserReader(
  getSession: AuthSessionReader,
  { requireVerifiedEmail }: { requireVerifiedEmail: boolean }
): SessionUserReader {
  return async (headers) => {
    const session = await getSession({
      headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (!session || (requireVerifiedEmail && !session.user.emailVerified)) return null;
    return { id: session.user.id, name: session.user.name, role: session.user.role };
  };
}
