import { expo } from '@better-auth/expo';
import {
  MIN_PASSWORD_LENGTH,
  newPasswordSchema,
  passwordRequirements,
  UserRole,
} from '@repo/contracts';
import {
  accounts,
  rateLimits,
  sessions,
  users,
  verifications,
  type Database,
} from '@repo/database';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { username } from 'better-auth/plugins';

import { authClientIpHeader } from './clientIp';
import type { createNovuMailer } from './novuMailer';

const basePath = '/api/auth';

export function createAuthService(
  db: Database,
  {
    webOrigin,
    sendMail,
    ...options
  }: {
    baseURL: string;
    secret: string;
    trustedOrigins: string[];
    webOrigin: string;
    sendMail?: ReturnType<typeof createNovuMailer>;
    socialProviders?: BetterAuthOptions['socialProviders'];
  }
) {
  return betterAuth({
    ...options,
    appName: 'SellerDesk',
    disabledPaths: ['/is-username-available'],
    basePath,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        rateLimit: rateLimits,
      },
      transaction: true,
    }),
    advanced: {
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: [authClientIpHeader] },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-up/email': { window: 60, max: 5 },
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-in/username': { window: 60, max: 10 },
        '/send-verification-email': { window: 60, max: 3 },
        '/change-password': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 5 },
        '/reset-password': { window: 60, max: 5 },
      },
    },
    user: {
      additionalFields: {
        role: { type: 'string', defaultValue: UserRole.USER, input: false },
      },
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: false },
    },
    databaseHooks: {
      user: {
        update: {
          before: async (user) => {
            const data = { ...user };
            delete data.username;
            return { data };
          },
        },
        create: {
          before: async (user) => {
            const prefix =
              user.name
                .toLowerCase()
                .replace(/[^a-z0-9]/g, '')
                .slice(0, 10) || 'user';
            const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 24);
            return { data: { ...user, username: `${prefix}_${suffix}` } };
          },
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      resetPasswordTokenExpiresIn: 30 * 60,
      revokeSessionsOnPasswordReset: true,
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
      sendVerificationEmail: async ({ user, url }) => {
        const link = new URL(url);
        link.searchParams.set('callbackURL', new URL('/auth?verified=1', webOrigin).href);
        try {
          await sendMail?.('verification', user, link.href);
        } catch {
          console.error('Could not dispatch the verification email.');
        }
      },
    },
    plugins: [expo(), username({ displayUsername: false, maxUsernameLength: 40 })],
    hooks: {
      before: createAuthMiddleware(async (context) => {
        const changingPassword =
          context.path === '/change-password' || context.path === '/reset-password';

        if (changingPassword && !newPasswordSchema.safeParse(context.body?.newPassword).success) {
          throw new APIError('BAD_REQUEST', { message: passwordRequirements });
        }
      }),
    },
  });
}
