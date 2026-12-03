import { Hono } from 'hono';

import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/errorHandler';
import { requestIdMiddleware } from './middleware/requestId';
import type { RequestContext } from './middleware/types';
import { AUTH_BASE_PATH } from './modules/auth/constants';
import type { AppDependencies } from './types';

/** Builds the API and mounts all auth endpoints under the shared auth prefix. */
export function createApp({ corsOrigins, authHandler }: AppDependencies) {
  return new Hono<RequestContext>()
    .use('*', requestIdMiddleware)
    .use('*', corsMiddleware(corsOrigins))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .route(AUTH_BASE_PATH, authHandler);
}

export type { AppType } from './types';
