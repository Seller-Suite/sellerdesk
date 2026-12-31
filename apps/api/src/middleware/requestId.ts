import { createMiddleware } from 'hono/factory';

import { REQUEST_ID_HEADER } from './constants';
import type { RequestContext } from './types';

/** Assigns a server-generated ID and returns it with the response. */
export const requestIdMiddleware = createMiddleware<RequestContext>(async (c, next) => {
  const id = crypto.randomUUID();
  c.set('requestId', id);
  c.header(REQUEST_ID_HEADER, id);
  try {
    await next();
  } finally {
    // A final raw response or downstream header must not replace the generated correlation id.
    c.header(REQUEST_ID_HEADER, id);
  }
});
