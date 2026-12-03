import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { routePath } from 'hono/route';

import { ERROR_CODES } from './constants';
import type { RequestContext } from './types';
import { getErrorDiagnostic } from './utils';

/** Logs safe request context for unexpected errors and returns a generic response. */
export const errorHandler: ErrorHandler<RequestContext> = (error, c) => {
  if (error instanceof HTTPException) {
    return c.json(
      { error: { code: ERROR_CODES.HTTP_ERROR, message: error.message } },
      error.status
    );
  }

  console.error('Unhandled API error', {
    requestId: c.get('requestId'),
    method: c.req.method,
    route: routePath(c),
    ...getErrorDiagnostic(error),
  });

  return c.json(
    { error: { code: ERROR_CODES.INTERNAL_ERROR, message: 'Something went wrong' } },
    500
  );
};
