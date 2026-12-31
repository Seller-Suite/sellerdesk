import { API_ERROR_CODES } from '@repo/contracts';
import type { MiddlewareHandler } from 'hono';

import { AUTH_MESSAGES } from './constants';
import { jsonError } from './utils';

/** Rejects a body that is not parseable JSON with 400 malformed_request, before schema validation runs. */
export const requireJsonBody: MiddlewareHandler = async (c, next) => {
  try {
    // Hono caches the body text, so the downstream JSON validator reuses the same bytes
    // instead of teeing a clone of the request stream. Existing route-specific limits still run first.
    await c.req.json();
  } catch {
    return jsonError(c, 400, API_ERROR_CODES.MALFORMED_REQUEST, AUTH_MESSAGES.MALFORMED_REQUEST);
  }
  return next();
};
