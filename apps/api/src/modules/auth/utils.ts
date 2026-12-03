import { socialProviders as supportedProviders } from '@repo/contracts';

import { DEFAULT_WEB_ORIGIN } from '../../constants';
import {
  AUTH_CLIENT_IP_HEADER,
  DEFAULT_USERNAME_PREFIX,
  USERNAME_PREFIX_LENGTH,
  USERNAME_SUFFIX_LENGTH,
} from './constants';
import type { AuthEnv } from './types';

/** Uses the first CORS origin as the destination for account email links. */
export function resolveWebOrigin([origin = DEFAULT_WEB_ORIGIN]: string[]) {
  const url = new URL(origin);
  if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('The first CORS_ORIGIN entry must be the exact web app origin.');
  }
  return origin;
}

/** Builds OAuth configuration and the public provider list for providers ready to sign in. */
export function resolveSocialProviders(env: AuthEnv, mailEnabled: boolean) {
  const providers = supportedProviders.flatMap((provider) => {
    // Facebook sign-in needs verification email delivery.
    if (provider === 'facebook' && !mailEnabled) {
      return [];
    }

    const prefix = provider.toUpperCase() as Uppercase<typeof provider>;
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    if (!clientId || !clientSecret) {
      return [];
    }

    return [[provider, { clientId, clientSecret, requireEmailVerification: true }]] as const;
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
