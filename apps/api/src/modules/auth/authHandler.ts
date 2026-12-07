import { ensureBillingAccount } from '../entitlements/utils';
import { isMailEnabled, sendMail } from '../mail';
import { buildAuthCodeMailPayload } from '../mail/templates';
import { createAuthService, createDrizzleAuthAdapter } from './authService';
import { createOtpGuards } from './otp/guards';
import { createAuthRouter } from './router';
import type { AuthHandlerOptions, AuthMailer } from './types';
import { createEmailAccountLookup, resolveSocialProviders } from './utils';

/** Configures Better Auth; returns its routes plus the session reader other routes use to check sign-in. */
export function createAuthHandler({ db, env, corsOrigins, rateLimiter }: AuthHandlerOptions) {
  const mailEnabled = isMailEnabled();
  const { configuration, names } = resolveSocialProviders(env);
  // Sends each one-time code through the Novu workflow for its kind, with the code in the payload.
  const sendAuthMail: AuthMailer | undefined = mailEnabled
    ? (kind, recipient, code) =>
        sendMail({
          workflow: env.NOVU_VERIFICATION_WORKFLOW,
          recipient,
          payload: buildAuthCodeMailPayload(kind, code),
        })
    : undefined;

  const auth = createAuthService(createDrizzleAuthAdapter(db), {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    rateLimiter,
    provisionBillingAccount: async (userId) => {
      await ensureBillingAccount(db, userId);
    },
    socialProviders: configuration,
    ...(sendAuthMail && { sendMail: sendAuthMail }),
    trustedOrigins: [...corsOrigins, `${env.APP_SCHEME}://`],
  });

  const authRouter = createAuthRouter({
    auth,
    db,
    socialProviders: names,
    mailEnabled,
    otpGuards: createOtpGuards(rateLimiter),
    findEmailAccount: createEmailAccountLookup(db),
  });

  return { authRouter, getSession: auth.api.getSession };
}
