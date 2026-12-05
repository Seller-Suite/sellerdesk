import { expo } from '@better-auth/expo';
import {
  emailAddressSchema,
  MIN_PASSWORD_LENGTH,
  newPasswordSchema,
  OTP_EXPIRY_SECONDS,
  OTP_LENGTH,
  passwordRequirements,
  UserRole,
} from '@repo/contracts';
import * as database from '@repo/database';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import { emailOTP, username } from 'better-auth/plugins';

import { RETRY_AFTER_HEADER } from '../../middleware/constants';
import {
  ACCOUNT_LINKING,
  AUTH_APP_NAME,
  AUTH_BASE_PATH,
  AUTH_CLIENT_IP_HEADER,
  AUTH_RATE_LIMIT,
  DISABLED_AUTH_PATHS,
  MAX_USERNAME_LENGTH,
  OTP_MAIL_KINDS,
  PATHS,
} from './constants';
import { OTP_INVALID_ERROR, OTP_MAX_ATTEMPTS, OTP_PURPOSE } from './otp/constants';
import { createOtpGuards } from './otp/guards';
import { createOtpHasher } from './otp/utils';
import type { AuthServiceOptions } from './types';
import { generateUsername } from './utils';

/** Lets Better Auth start mail delivery without awaiting it, so response time does not reveal whether an account exists. */
function runAuthTaskInBackground(task: Promise<unknown>) {
  // Better Auth already logs failures; this only stops an unhandled rejection and logs no address, code or provider detail.
  task.catch(() => {
    console.error('Background auth task failed.');
  });
}

/** Maps the Drizzle schema to Better Auth's tables; the caller decides which adapter Better Auth uses. */
export function createDrizzleAuthAdapter(db: database.Database) {
  return drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: database.users,
      session: database.sessions,
      account: database.accounts,
      verification: database.verifications,
    },
    transaction: true,
  });
}

/** Configures Better Auth with SellerDesk's data adapter and security policies. */
export function createAuthService(
  adapter: BetterAuthOptions['database'],
  { sendMail, rateLimiter, secret, ...options }: AuthServiceOptions
) {
  const hashOtp = createOtpHasher(secret);
  const otpGuards = createOtpGuards(rateLimiter);
  return betterAuth({
    ...options,
    secret,
    appName: AUTH_APP_NAME,
    disabledPaths: DISABLED_AUTH_PATHS,
    basePath: AUTH_BASE_PATH,
    database: adapter,
    advanced: {
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: [AUTH_CLIENT_IP_HEADER] },
      backgroundTasks: { handler: runAuthTaskInBackground },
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
            return { allowed: true, retryAfter: null };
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
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      // Better Auth defaults to the email/password or provider policy for each sign-up.
      autoSignInAfterVerification: true,
      /** Refuses a code for an account that is already verified, so a stored code can never sign that account in. */
      beforeEmailVerification: async (user) => {
        if (user.emailVerified) {
          throw APIError.from('BAD_REQUEST', OTP_INVALID_ERROR);
        }
      },
    },
    plugins: [
      expo(),
      username({ displayUsername: false, maxUsernameLength: MAX_USERNAME_LENGTH }),
      emailOTP({
        otpLength: OTP_LENGTH,
        expiresIn: OTP_EXPIRY_SECONDS,
        // The guard's per-address budget is the binding limit. A code lives 10 minutes and can span two
        // 15-minute windows, so twice the budget is the most guesses one code can receive before it is burned.
        allowedAttempts: OTP_MAX_ATTEMPTS * 2,
        // Codes are stored as a keyed HMAC, so reading the verifications table does not reveal a live code.
        storeOTP: { hash: hashOtp },
        resendStrategy: 'rotate',
        disableSignUp: true,
        overrideDefaultEmailVerification: true,
        changeEmail: { enabled: true },
        // Better Auth stores a code before this hook runs, even for a verified account. This hook only decides whether mail goes out;
        // beforeEmailVerification and the verification resend handler are what stop a stored code from signing a verified account in.
        sendVerificationOTP: async ({ email, otp, type }, ctx) => {
          // Only the purposes SellerDesk issues codes for trigger mail; other purposes are ignored.
          const mailKind = OTP_MAIL_KINDS[type];
          if (!mailKind) {
            return;
          }

          try {
            if (type === OTP_PURPOSE.EMAIL_CHANGE) {
              const user = ctx?.context.session?.user;
              if (user && sendMail) {
                // Use an address-specific Novu subscriber so the code goes to the proposed address.
                const id = await hashOtp(`email-change:${user.id}:${email}`);
                await sendMail(mailKind, { id, email }, otp);
              }
              return;
            }

            const account = await ctx?.context.internalAdapter.findUserByEmail(email);
            if (
              !account ||
              (type === OTP_PURPOSE.EMAIL_VERIFICATION && account.user.emailVerified)
            ) {
              return;
            }
            await sendMail?.(mailKind, { id: account.user.id, email: account.user.email }, otp);
          } catch {
            // Logs a fixed message only: no address, code or provider detail.
            console.error('Could not dispatch the one-time code email.');
          }
        },
      }),
    ],
    hooks: {
      // Applies the password policy and restricts email verification for Facebook accounts.
      before: createAuthMiddleware(async (context) => {
        const isEmailChangeRequest = context.path === PATHS.REQUEST_EMAIL_CHANGE;
        if (isEmailChangeRequest || context.path === PATHS.CONFIRM_EMAIL_CHANGE) {
          const session = await getAuthoritativeSessionFromCtx(context);
          if (!session) throw new APIError('UNAUTHORIZED');
          if (session.user.emailVerified) throw APIError.from('BAD_REQUEST', OTP_INVALID_ERROR);

          const address = emailAddressSchema.safeParse(context.body?.newEmail);
          if (!address.success) throw APIError.from('BAD_REQUEST', OTP_INVALID_ERROR);

          const purpose = OTP_PURPOSE.EMAIL_CHANGE;
          const limit = isEmailChangeRequest
            ? await otpGuards.reserveResend(purpose, address.data)
            : await otpGuards.reserveAttempt(purpose, `${session.user.id}:${address.data}`);
          const budget =
            isEmailChangeRequest && limit.allowed
              ? await otpGuards.reserveHourlySend(purpose, address.data)
              : limit;
          if (!budget.allowed) {
            throw new APIError('TOO_MANY_REQUESTS', undefined, {
              [RETRY_AFTER_HEADER]: String(budget.retryAfter),
            });
          }
        }

        const isCodeReset = context.path === PATHS.RESET_PASSWORD_WITH_CODE;
        const isRecoveryRequest = context.path === PATHS.REQUEST_RECOVERY_CODE;
        const isRecovery =
          isRecoveryRequest || isCodeReset || context.path === PATHS.CHECK_RECOVERY_CODE;
        const isVerification = context.path === PATHS.VERIFY_EMAIL_CODE;
        const email: unknown = context.body?.email;
        if ((isRecovery || isVerification) && typeof email === 'string') {
          const account = await context.context.internalAdapter.findUserByEmail(
            email.toLowerCase(),
            {
              includeAccounts: true,
            }
          );
          if (
            account &&
            !account.user.emailVerified &&
            account.accounts.some(({ providerId }) => providerId === 'facebook')
          ) {
            // The mailbox alone cannot grant access to a Facebook user's workspace.
            if (isRecoveryRequest) return context.json({ success: true });
            if (isRecovery) throw APIError.from('BAD_REQUEST', OTP_INVALID_ERROR);
            const session = await getAuthoritativeSessionFromCtx(context);
            if (session?.user.id !== account.user.id) {
              throw APIError.from('BAD_REQUEST', OTP_INVALID_ERROR);
            }
          }
        }

        const changingPassword = isCodeReset || context.path === PATHS.CHANGE_PASSWORD;
        const newPassword = isCodeReset ? context.body?.password : context.body?.newPassword;

        if (changingPassword && !newPasswordSchema.safeParse(newPassword).success) {
          throw new APIError('BAD_REQUEST', { message: passwordRequirements });
        }
        return undefined;
      }),
    },
  });
}
