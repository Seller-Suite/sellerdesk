import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';

export const errorHandler: ErrorHandler = (error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: { code: 'http_error', message: error.message } }, error.status);
  }

  console.error('Unhandled API error:', error.name);

  return c.json({ error: { code: 'internal_error', message: 'Something went wrong' } }, 500);
};
