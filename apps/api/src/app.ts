import type { SocialProvider } from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/errorHandler';
import { createAdminRoutes, type AdminUsersDependencies } from './modules/auth/admin/routes';

export type AppDependencies = {
  corsOrigins: string[];
  socialProviders?: SocialProvider[];
  adminUsers: AdminUsersDependencies;
  authHandler: (request: Request) => Promise<Response>;
};

export function createApp({
  adminUsers,
  corsOrigins,
  authHandler,
  socialProviders = [],
}: AppDependencies) {
  return new Hono()
    .use('*', corsMiddleware(corsOrigins))
    .use('/api/auth/*', bodyLimit({ maxSize: 10 * 1024 }))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .get('/api/auth/providers', (c) => c.json({ providers: socialProviders }))
    .route('/api/admin', createAdminRoutes(adminUsers))
    .on(['GET', 'POST'], '/api/auth/*', (c) => authHandler(c.req.raw));
}

export type AppType = ReturnType<typeof createApp>;
