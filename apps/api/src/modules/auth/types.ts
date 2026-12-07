import type { BetterAuthOptions } from 'better-auth';
import type { SocialProvider } from '@repo/contracts';
import type { Database } from '@repo/database';

import type { OAuthProviderId } from '../../constants';
import type { Env } from '../../env/types';
import type { RateLimiter } from '../../rateLimit/types';
import type { AuthMailKind } from '../mail/types';
import type { OtpGuards } from './otp/guards';

/** Sends a one-time code email to a recipient. */
export type AuthMailer = (
  kind: AuthMailKind,
  recipient: { id: string; email: string },
  code: string
) => Promise<void>;

export type AuthHandler = (request: Request) => Promise<Response>;

/** Which kind of auth call produced a response; decides how throttling and error codes are reported. */
export type AuthResponseFlow = 'send-code' | 'verify-code';

/** The part of an account that the code handlers need: whether its email has been verified. */
export type EmailAccount = { emailVerified: boolean };

export type AuthRequestOptions = {
  mailEnabled: boolean;
  otpGuards: OtpGuards;
  /** Finds the account that uses an address, or null when none does; verification code resends read it. */
  findEmailAccount: (email: string) => Promise<EmailAccount | null>;
};

export type AuthSessionReader = (options: {
  headers: Headers;
  query: { disableCookieCache: true; disableRefresh: true };
}) => Promise<{ user: { id: string; name: string; role: string; emailVerified: boolean } } | null>;

export type AuthRouterOptions = AuthRequestOptions & {
  auth: { handler: AuthHandler; api: { getSession: AuthSessionReader } };
  db: Database;
  socialProviders: SocialProvider[];
};

/** Environment values read by the auth module; OAuth credentials cover only the configurable providers. */
export type AuthEnv = Pick<
  Env,
  | 'BETTER_AUTH_URL'
  | 'BETTER_AUTH_SECRET'
  | 'APP_SCHEME'
  | 'NOVU_VERIFICATION_WORKFLOW'
  | `${Uppercase<OAuthProviderId>}_CLIENT_ID`
  | `${Uppercase<OAuthProviderId>}_CLIENT_SECRET`
>;

export type AuthHandlerOptions = {
  db: Database;
  env: AuthEnv;
  corsOrigins: string[];
  rateLimiter: RateLimiter;
};

export type AuthServiceOptions = {
  baseURL: string;
  secret: string;
  trustedOrigins: string[];
  rateLimiter: RateLimiter;
  sendMail?: AuthMailer;
  /** Creates the new user's billing account and free subscription; a failure is logged and never blocks sign-in. */
  provisionBillingAccount?: (userId: string) => Promise<void>;
  socialProviders?: BetterAuthOptions['socialProviders'];
};
