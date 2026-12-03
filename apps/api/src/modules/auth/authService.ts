import { expo } from '@better-auth/expo';
import {
  MIN_PASSWORD_LENGTH,
  newPasswordSchema,
  passwordRequirements,
  UserRole,
} from '@repo/contracts';
import { accounts, sessions, users, verifications, type Database } from '@repo/database';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { username } from 'better-auth/plugins';
import { HTTPException } from 'hono/http-exception';

import {
  ACCOUNT_LINKING,
  AUTH_APP_NAME,
  AUTH_BASE_PATH,
  AUTH_CLIENT_IP_HEADER,
  AUTH_RATE_LIMIT,
  DISABLED_AUTH_PATHS,
  MAX_USERNAME_LENGTH,
  PASSWORD_RESET_TTL_SECONDS,
  PATHS,
  VERIFICATION_CALLBACK,
} from './constants';
import type { AuthServiceOptions } from './types';
import { generateUsername } from './utils';

/** Configures Better Auth with SellerDesk's data adapter and security policies. */
export function createAuthService(
  db: Database,
  { webOrigin, sendMail, rateLimiter, ...options }: AuthServiceOptions
) {
  return betterAuth({
    ...options,
    appName: AUTH_APP_NAME,
    disabledPaths: DISABLED_AUTH_PATHS,
    basePath: AUTH_BASE_PATH,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
      },
      transaction: true,
    }),
    advanced: {
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: [AUTH_CLIENT_IP_HEADER] },
    },
    session: { cookieCache: { enabled: true } },
    rateLimit: {
      ...AUTH_RATE_LIMIT,
      customStorage: {
        /** Uses the shared Redis limiter for Better Auth's endpoint and IP policies. */
        async consume(key, rule) {
          try {
            return await rateLimiter.consume('auth', key, rule);
          } catch {
            console.error('Auth rate-limit storage is unavailable.');
            throw new HTTPException(503, {
              message: 'Authentication is temporarily unavailable.',
            });
          }
        },
      },
    },
    user: {
      additionalFields: {
        role: { type: 'string', defaultValue: UserRole.USER, input: false },
      },
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: ACCOUNT_LINKING,
    },
    databaseHooks: {
      user: {
        update: {
          /** Keeps the generated username unchanged during profile updates. */
          before: async (user) => {
            const data = { ...user };
            delete data.username;
            return { data };
          },
        },
        create: {
          /** Assigns a server-generated username to each new user. */
          before: async (user) => {
            return { data: { ...user, username: generateUsername(user.name) } };
          },
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: PASSWORD_RESET_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      /** Sends an account recovery link using the configured mail provider. */
      sendResetPassword: async ({ user, url }) => {
        try {
          await sendMail?.('passwordReset', user, url);
        } catch {
          console.error('Could not dispatch the password reset email.');
        }
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      /** Sends an email verification link with the configured web callback. */
      sendVerificationEmail: async ({ user, url }) => {
        const link = new URL(url);
        link.searchParams.set('callbackURL', new URL(VERIFICATION_CALLBACK, webOrigin).href);
        try {
          await sendMail?.('verification', user, link.href);
        } catch {
          console.error('Could not dispatch the verification email.');
        }
      },
    },
    plugins: [expo(), username({ displayUsername: false, maxUsernameLength: MAX_USERNAME_LENGTH })],
    hooks: {
      // Apply the shared password policy to resets and password changes.
      before: createAuthMiddleware(async (context) => {
        const changingPassword =
          context.path === PATHS.CHANGE_PASSWORD || context.path === PATHS.RESET_PASSWORD;

        if (changingPassword && !newPasswordSchema.safeParse(context.body?.newPassword).success) {
          throw new APIError('BAD_REQUEST', { message: passwordRequirements });
        }
      }),
    },
  });
}
