import { isMailEnabled, sendMail } from '../mail';
import { buildAuthCodeMail } from '../mail/templates';
import { createAuthService, createDrizzleAuthAdapter } from './authService';
import { createOtpGuards } from './otp/guards';
import { createAuthRouter } from './router';
import type { AuthHandlerOptions, AuthMailer } from './types';
import { createEmailAccountLookup, resolveSocialProviders } from './utils';

/** Configures Better Auth; returns its routes plus the session reader other routes use to check sign-in. */
export function createAuthHandler({ db, env, corsOrigins, rateLimiter }: AuthHandlerOptions) {
  const mailEnabled = isMailEnabled();
  const { configuration, names } = resolveSocialProviders(env);
  // Send the appropriate code email directly to the requested address.
  const sendAuthMail: AuthMailer | undefined = mailEnabled
    ? (kind, to, code) => sendMail({ to, ...buildAuthCodeMail(kind, code) })
    : undefined;

  const auth = createAuthService(createDrizzleAuthAdapter(db), {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    rateLimiter,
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
