import { API_ERROR_CODES } from '@repo/contracts';
import type { MiddlewareHandler } from 'hono';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from './constants';
import type { AuthContext, SessionUserReader } from './types';
import { jsonError } from './utils';

/** Requires a live signed-in session; email verification is not required, stores the user on the request and marks the response private. */
export function requireAuth(getSessionUser: SessionUserReader): MiddlewareHandler<AuthContext> {
  return async (c, next) => {
    c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    try {
      const user = await getSessionUser(c.req.raw.headers);

      if (!user) {
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
      }

      c.set('user', user);
      return await next();
    } finally {
      // Reassert the private boundary for the actual response, including raw responses and errors.
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    }
  };
}
