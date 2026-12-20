import { createDatabase } from '@repo/database';
import Redis from 'ioredis';

import { createApp } from './app';
import { parseEnv } from './env';
import { parseCorsOrigins } from './env/utils';
import { createAuthHandler } from './modules/auth/authHandler';
import { createSessionUserReader, withAuthClientIp } from './modules/auth/utils';
import { initializeMail } from './modules/mail';
import { createWorkspaceRoutes } from './modules/workspaces/routes';
import { createWorkspacesDependencies } from './modules/workspaces/utils';
import { createRateLimiter } from './rateLimit/utils';
import type { BunRequestServer } from './types';

const env = parseEnv(process.env);
initializeMail(
  env.MAILEROO_SENDING_KEY && env.MAIL_FROM_EMAIL
    ? {
        sendingKey: env.MAILEROO_SENDING_KEY,
        fromEmail: env.MAIL_FROM_EMAIL,
        fromName: env.MAIL_FROM_NAME,
      }
    : undefined
);
const { db } = createDatabase(env.DATABASE_URL);
const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
const redis = new Redis(env.REDIS_URL, {
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 1000,
  connectTimeout: 3000,
});
const rateLimiter = createRateLimiter(redis, env.REDIS_RATE_LIMIT_PREFIX);
const { authRouter, getSession } = createAuthHandler({ db, env, corsOrigins, rateLimiter });
const workspaceRoutes = createWorkspaceRoutes(
  createWorkspacesDependencies(
    db,
    createSessionUserReader(getSession, { requireVerifiedEmail: false })
  )
);
const app = createApp({ corsOrigins, authHandler: authRouter, workspaceRoutes });

export default {
  port: env.API_PORT,
  /** Adds the trusted connection address before dispatching the request. */
  fetch(request: Request, server: BunRequestServer) {
    const proxyHeader = env.AUTH_TRUSTED_PROXY_IP_HEADER;
    const address = proxyHeader
      ? (request.headers.get(proxyHeader) ?? undefined)
      : server.requestIP(request)?.address;
    return app.fetch(withAuthClientIp(request, address));
  },
};
