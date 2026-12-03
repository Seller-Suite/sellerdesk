import type { z } from 'zod';

import { ERROR_CODES } from './constants';
import type { AuthHandler } from '../types';

/** Returns the response used when the mail integration is unavailable. */
export function emailUnavailable() {
  return Response.json(
    { code: ERROR_CODES.EMAIL_UNAVAILABLE, message: 'Account email is unavailable right now.' },
    { status: 503 }
  );
}

/** Validates the JSON body and calls the auth handler with only the parsed fields. */
export async function validateAndHandleAuthRequest(
  request: Request,
  authHandler: AuthHandler,
  schema: z.ZodType<object>
) {
  const body = await request.json().catch(() => null);
  const validated = schema.safeParse(body);

  if (!validated.success) {
    return Response.json(
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message: validated.error.issues[0]?.message ?? 'Invalid input.',
      },
      { status: 400 }
    );
  }

  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  headers.delete('Content-Length');

  return authHandler(
    new Request(request.url, {
      method: request.method,
      body: JSON.stringify(validated.data),
      headers,
    })
  );
}
