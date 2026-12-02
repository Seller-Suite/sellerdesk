import { createDatabase } from '@repo/database';

import { createApp } from './app';
import { parseEnv } from './env';
import { parseCorsOrigins } from './env/utils';
import { createAuthHandler } from './modules/auth/authHandler';
import { withAuthClientIp } from './modules/auth/utils';
import type { BunRequestServer } from './types';

const env = parseEnv(process.env);
const { db } = createDatabase(env.DATABASE_URL);
const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
const authHandler = createAuthHandler({ db, env, corsOrigins });
const app = createApp({ corsOrigins, authHandler });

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
