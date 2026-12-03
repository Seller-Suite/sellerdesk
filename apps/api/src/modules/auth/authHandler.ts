import { createAuthService } from './authService';
import { createNovuMailer } from './mail';
import { createAuthRouter } from './router';
import type { AuthHandlerOptions } from './types';
import { resolveSocialProviders, resolveWebOrigin } from './utils';

/** Configures Better Auth and mounts its endpoints with SellerDesk's auth routes. */
export function createAuthHandler({ db, env, corsOrigins, rateLimiter }: AuthHandlerOptions) {
  const webOrigin = resolveWebOrigin(corsOrigins);
  const { configuration, names } = resolveSocialProviders(env);
  const sendMail = env.NOVU_API_KEY
    ? createNovuMailer(env.NOVU_API_KEY, {
        verification: env.NOVU_VERIFICATION_WORKFLOW,
        passwordReset: env.NOVU_PASSWORD_RESET_WORKFLOW,
      })
    : undefined;

  const auth = createAuthService(db, {
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    webOrigin,
    rateLimiter,
    socialProviders: configuration,
    ...(sendMail && { sendMail }),
    trustedOrigins: [...corsOrigins, `${env.APP_SCHEME}://`],
  });

  return createAuthRouter({
    auth,
    db,
    socialProviders: names,
    webOrigin,
    mailEnabled: Boolean(sendMail),
  });
}
