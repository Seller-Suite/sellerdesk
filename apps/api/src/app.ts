import { metaWebhook } from './webhooks/metaWebhook';
import { Hono } from 'hono';

import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/errorHandler';
import { requestIdMiddleware } from './middleware/requestId';
import type { RequestContext } from './middleware/types';
import { AUTH_BASE_PATH } from './modules/auth/constants';
import { WORKSPACES_BASE_PATH } from './modules/workspaces/constants';
import type { AppDependencies } from './types';

/** Builds the API and mounts auth, inbox and workspace endpoints under their prefixes. */
export function createApp({
  corsOrigins,
  authHandler,
  inboxRoutes,
  workspaceRoutes,
  receiver,
}: AppDependencies) {
  return new Hono<RequestContext>()
    .use('*', requestIdMiddleware)
    .use('*', corsMiddleware(corsOrigins))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .route('/webhooks/meta', metaWebhook(receiver))
    .route(AUTH_BASE_PATH, authHandler)
    .route('/', inboxRoutes)
    .route(WORKSPACES_BASE_PATH, workspaceRoutes);
}

export type { AppType } from './types';
