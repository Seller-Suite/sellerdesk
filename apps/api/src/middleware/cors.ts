import { cors } from 'hono/cors';

export function corsMiddleware(origins: string[]) {
  return cors({
    origin: origins,
    credentials: true,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    exposeHeaders: ['X-Retry-After'],
    maxAge: 600,
  });
}
