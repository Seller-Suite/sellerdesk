import { cors } from 'hono/cors';

export function corsMiddleware(origins: string[]) {
  return cors({
    origin: origins,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    maxAge: 600,
  });
}
