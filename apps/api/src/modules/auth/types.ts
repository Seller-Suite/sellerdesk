import type { BetterAuthOptions } from 'better-auth';
import type { SocialProvider } from '@repo/contracts';
import type { Database } from '@repo/database';

import type { Env } from '../../env/types';
import type { RateLimiter } from '../../rateLimit/types';

export type AuthMailer = (
  kind: 'verification' | 'passwordReset',
  user: { id: string; email: string },
  url: string
) => Promise<void>;
export type AuthHandler = (request: Request) => Promise<Response>;

export type AuthRequestOptions = {
  webOrigin: string;
  mailEnabled: boolean;
};

export type AuthSessionReader = (options: {
  headers: Headers;
  query: { disableCookieCache: true; disableRefresh: true };
}) => Promise<{ user: { role: string; emailVerified: boolean } } | null>;

export type AuthRouterOptions = AuthRequestOptions & {
  auth: { handler: AuthHandler; api: { getSession: AuthSessionReader } };
  db: Database;
  socialProviders: SocialProvider[];
};

export type AuthEnv = Pick<
  Env,
  | 'BETTER_AUTH_URL'
  | 'BETTER_AUTH_SECRET'
  | 'APP_SCHEME'
  | 'NOVU_VERIFICATION_WORKFLOW'
  | 'NOVU_PASSWORD_RESET_WORKFLOW'
  | `${Uppercase<SocialProvider>}_CLIENT_ID`
  | `${Uppercase<SocialProvider>}_CLIENT_SECRET`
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
  webOrigin: string;
  sendMail?: AuthMailer;
  rateLimiter: RateLimiter;
  socialProviders?: BetterAuthOptions['socialProviders'];
};
