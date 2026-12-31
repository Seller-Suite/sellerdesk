import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';

import { ERROR_CODES } from './constants';
import type { RequestContext } from './types';
import { getErrorDiagnostic } from './utils';

/** Logs only safe request context and the existing allowlisted diagnostic category, never exception messages. */
function reportUnexpectedError(error: unknown, c: Parameters<ErrorHandler<RequestContext>>[1]) {
  console.error('Unhandled API error', {
    requestId: c.get('requestId'),
    method: c.req.method,
    route: routePath(c),
    ...getErrorDiagnostic(error),
  });
}

/** Preserves the HTTP status and error code, but never exposes an exception's untrusted message or body. */
export const errorHandler: ErrorHandler<RequestContext> = (error, c) => {
  if (error instanceof HTTPException) {
    if (error.status >= 500) reportUnexpectedError(error, c);
    return c.json(
      { error: { code: ERROR_CODES.HTTP_ERROR, message: 'Request failed' } },
      error.status
    );
  }

  reportUnexpectedError(error, c);
  return c.json(
    { error: { code: ERROR_CODES.INTERNAL_ERROR, message: 'Something went wrong' } },
    500
  );
};
