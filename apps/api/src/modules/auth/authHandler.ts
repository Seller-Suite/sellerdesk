import { isMailEnabled, sendMail } from '../mail';
import { buildAuthCodeMailPayload } from '../mail/templates';
import { createAuthService, createDrizzleAuthAdapter } from './authService';
import { createOtpGuards } from './otp/guards';
import { createAuthRouter } from './router';
import type { AuthHandlerOptions, AuthMailer } from './types';
import { createEmailAccountLookup, resolveSocialProviders } from './utils';

/** Configures Better Auth and mounts its endpoints with SellerDesk's auth routes. */
export function createAuthHandler({ db, env, corsOrigins, rateLimiter }: AuthHandlerOptions) {
  const mailEnabled = isMailEnabled();
  const { configuration, names } = resolveSocialProviders(env, mailEnabled);
  // Sends each one-time code through the Novu workflow for its kind, with the code in the payload.
  const sendAuthMail: AuthMailer | undefined = mailEnabled
    ? (kind, recipient, code) =>
        sendMail({
          workflow:
            kind === 'verification'
              ? env.NOVU_VERIFICATION_WORKFLOW
              : env.NOVU_PASSWORD_RESET_WORKFLOW,
          recipient,
          payload: buildAuthCodeMailPayload(kind, code),
        })
    : undefined;

  const auth = createAuthService(createDrizzleAuthAdapter(db), {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    rateLimiter,
    socialProviders: configuration,
    ...(sendAuthMail && { sendMail: sendAuthMail }),
    trustedOrigins: [...corsOrigins, `${env.APP_SCHEME}://`],
  });

  return createAuthRouter({
    auth,
    db,
    socialProviders: names,
    mailEnabled,
    otpGuards: createOtpGuards(rateLimiter),
    findEmailAccount: createEmailAccountLookup(db),
  });
}
