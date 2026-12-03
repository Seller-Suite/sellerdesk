import { isMailEnabled, sendMail } from '../mail';
import { createAuthService } from './authService';
import { createAuthRouter } from './router';
import type { AuthHandlerOptions, AuthMailer } from './types';
import { resolveSocialProviders, resolveWebOrigin } from './utils';

/** Configures Better Auth and mounts its endpoints with SellerDesk's auth routes. */
export function createAuthHandler({ db, env, corsOrigins, rateLimiter }: AuthHandlerOptions) {
  const webOrigin = resolveWebOrigin(corsOrigins);
  const mailEnabled = isMailEnabled();
  const { configuration, names } = resolveSocialProviders(env, mailEnabled);
  // Maps auth email events to their configured workflows and template fields.
  const sendAuthMail: AuthMailer | undefined = mailEnabled
    ? (kind, recipient, url) => {
        const verification = kind === 'verification';
        return sendMail({
          workflow: verification
            ? env.NOVU_VERIFICATION_WORKFLOW
            : env.NOVU_PASSWORD_RESET_WORKFLOW,
          recipient,
          payload: verification ? { confirmationLink: url } : { resetLink: url },
        });
      }
    : undefined;

  const auth = createAuthService(db, {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    webOrigin,
    rateLimiter,
    socialProviders: configuration,
    ...(sendAuthMail && { sendMail: sendAuthMail }),
    trustedOrigins: [...corsOrigins, `${env.APP_SCHEME}://`],
  });

  return createAuthRouter({
    auth,
    db,
    socialProviders: names,
    webOrigin,
    mailEnabled,
  });
}
