import { Hono } from 'hono';

import { corsMiddleware } from './middleware/cors';
import { errorHandler } from './middleware/errorHandler';
import { createAuthRoutes } from './modules/auth/authRoutes';
import { createAuthService } from './modules/auth/authService';
import type { UserRepository } from './modules/auth/types';

export type AppDependencies = {
  corsOrigins: string[];
  users: UserRepository;
};

export function createApp({ corsOrigins, users }: AppDependencies) {
  return new Hono()
    .use('*', corsMiddleware(corsOrigins))
    .onError(errorHandler)
    .get('/health', (c) => c.json({ status: 'ok' }))
    .route('/auth', createAuthRoutes(createAuthService(users)));
}

export type AppType = ReturnType<typeof createApp>;
