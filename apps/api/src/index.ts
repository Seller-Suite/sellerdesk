import { socialProviders as supportedProviders } from '@repo/contracts';
import { createDatabase, users } from '@repo/database';
import { desc } from 'drizzle-orm';

import { createApp } from './app';
import { parseCorsOrigins, parseEnv } from './env';
import { createAuthInputHandler } from './modules/auth/authInput';
import { createAuthService } from './modules/auth/authService';
import { createNovuMailer } from './modules/auth/novuMailer';
import { withAuthClientIp } from './modules/auth/clientIp';

const env = parseEnv(process.env);
const { db } = createDatabase(env.DATABASE_URL);
const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
const [webOrigin = 'http://localhost:8081'] = corsOrigins;
const url = new URL(webOrigin);
if (url.origin !== webOrigin || !['http:', 'https:'].includes(url.protocol)) {
  throw new Error('The first CORS_ORIGIN entry must be the exact web app origin.');
}

const socialProviders = Object.fromEntries(
  supportedProviders.flatMap((provider) => {
    const prefix = provider.toUpperCase() as Uppercase<typeof provider>;
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    return clientId && clientSecret
      ? [[provider, { clientId, clientSecret, requireEmailVerification: true }]]
      : [];
  })
);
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
  socialProviders,
  ...(sendMail && { sendMail }),
  trustedOrigins: [...corsOrigins, `${env.APP_SCHEME}://`],
});

const app = createApp({
  corsOrigins,
  socialProviders: supportedProviders.filter((provider) =>
    Object.hasOwn(socialProviders, provider)
  ),
  authHandler: createAuthInputHandler(auth.handler, { webOrigin, mailEnabled: Boolean(sendMail) }),
  adminUsers: {
    getSessionUser: async (headers) => {
      const session = await auth.api.getSession({
        headers,
        query: { disableCookieCache: true, disableRefresh: true },
      });
      return session?.user.emailVerified ? session.user : null;
    },
    listUsers: async ({ limit, offset }) => {
      const rows = await db
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          emailVerified: users.emailVerified,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
        .orderBy(desc(users.createdAt), desc(users.id))
        .limit(limit)
        .offset(offset);

      return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    },
  },
});

export default {
  port: env.API_PORT,
  fetch(request: Request, server: { requestIP(request: Request): { address: string } | null }) {
    const proxyHeader = env.AUTH_TRUSTED_PROXY_IP_HEADER;
    const address = proxyHeader
      ? (request.headers.get(proxyHeader) ?? undefined)
      : server.requestIP(request)?.address;
    return app.fetch(withAuthClientIp(request, address));
  },
};
