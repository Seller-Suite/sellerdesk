import { cors } from 'hono/cors';

import {
  CORS_ALLOWED_HEADERS,
  CORS_MAX_AGE_SECONDS,
  CORS_METHODS,
  REQUEST_ID_HEADER,
  RETRY_AFTER_HEADER,
} from './constants';

/** Allows configured browser origins to send credentials and read diagnostic headers. */
export function corsMiddleware(origins: string[]) {
  return cors({
    origin: origins,
    credentials: true,
    allowMethods: CORS_METHODS,
    allowHeaders: CORS_ALLOWED_HEADERS,
    exposeHeaders: [RETRY_AFTER_HEADER, REQUEST_ID_HEADER],
    maxAge: CORS_MAX_AGE_SECONDS,
  });
}
