import { createOutbound } from './modules/inbox/outbound';
import { createInboxRoutes } from './modules/inbox/routes';
import { metaNative } from './modules/integrations/metaNative/metaWebhookVerifier';
import { startDrain } from './modules/inbox/loops/webhookDrain';
import { startOutboxSender } from './modules/inbox/loops/outboxSender';
import {
  GRAPH_CHANNEL_LIMIT_PER_MINUTE,
  GRAPH_TIMEOUT_MS,
  GRAPH_WORKSPACE_LIMIT_PER_MINUTE,
} from './modules/inbox/constants';
import { graphClient } from './modules/integrations/metaNative/metaGraphClient';
import { whatsappSendMessage } from './modules/integrations/metaNative/whatsapp/whatsappSendMessage';
import { createSecretBoxFromEnv } from './secrets';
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
import { createShutdown } from './shutdown';
import { metaWebhook } from './webhooks/metaWebhook';
import type { BunRequestServer } from './types';

// Keep the Bun runtime surface local to the server entry point.
declare const Bun: {
  serve(options: {
    port: number;
    fetch(request: Request, server: BunRequestServer): Response | Promise<Response>;
  }): { stop(): Promise<void> };
};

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
const { db, close } = createDatabase(env.DATABASE_URL);
const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
const redis = new Redis(env.REDIS_URL, {
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  commandTimeout: 1000,
  connectTimeout: 3000,
});
const rateLimiter = createRateLimiter(redis, env.REDIS_RATE_LIMIT_PREFIX);
const { authRouter, getSession } = createAuthHandler({ db, env, corsOrigins, rateLimiter });
const workspaceDependencies = createWorkspacesDependencies(
  db,
  createSessionUserReader(getSession, { requireVerifiedEmail: false })
);
const workspaceRoutes = createWorkspaceRoutes(workspaceDependencies);
// Build the sender before serving so a misconfigured one stops startup instead of queueing sends.
const senderDeps = env.INBOX_LOOPS_ENABLED
  ? {
      db,
      secrets: createSecretBoxFromEnv(env),
      provider: whatsappSendMessage(
        graphClient(env, {
          redis,
          request: fetch,
          workspaceLimit: GRAPH_WORKSPACE_LIMIT_PER_MINUTE,
          channelLimit: GRAPH_CHANNEL_LIMIT_PER_MINUTE,
          timeoutMs: GRAPH_TIMEOUT_MS,
        })
      ),
      leaseSeconds: env.INBOX_OUTBOX_STALE_AFTER_SECONDS,
    }
  : undefined;
const inboxRoutes = createInboxRoutes({
  db,
  // Provider sends are accepted only when a sender runs; otherwise they would queue unseen.
  outbound: createOutbound(senderDeps !== undefined),
  getSessionUser: workspaceDependencies.getSessionUser,
  findMembership: workspaceDependencies.findMembership,
});
const app = createApp({
  webhookRoutes: metaWebhook({
    db,
    provider: metaNative(env),
    maxBytes: env.INBOX_WEBHOOK_MAX_BYTES,
  }),
  corsOrigins,
  authHandler: authRouter,
  inboxRoutes,
  workspaceRoutes,
});

const server = Bun.serve({
  port: env.API_PORT,
  /** Adds the trusted connection address before dispatching the request. */
  fetch(request: Request, server: BunRequestServer) {
    const proxyHeader = env.AUTH_TRUSTED_PROXY_IP_HEADER;
    const address = proxyHeader
      ? (request.headers.get(proxyHeader) ?? undefined)
      : server.requestIP(request)?.address;
    return app.fetch(withAuthClientIp(request, address));
  },
});

if (senderDeps) {
  const stopDrain = startDrain(db);
  const stopSender = startOutboxSender(senderDeps);
  const shutdown = createShutdown(
    () => server.stop(),
    () => Promise.all([stopDrain(), stopSender()]).then(() => undefined),
    async () => {
      redis.disconnect();
      await close();
    }
  );
  // Wait for HTTP and the current receipt before exiting on either signal.
  const terminate = () => {
    void shutdown().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };
  process.on('SIGTERM', terminate);
  process.on('SIGINT', terminate);
}
