import { AUTH_ERROR_CODES } from '@repo/contracts';
import type { z } from 'zod';

import type { AuthHandler, AuthResponseFlow } from '../types';
import { authErrorResponse, normalizeAuthResponse } from '../utils';
import { ERROR_CODES, ROOT_FIELD_KEY } from './constants';

export type ParsedAuthBody<T> = { success: true; data: T } | { success: false; response: Response };

/** Returns the 503 auth error used when the mail integration is unavailable; the check runs before any account lookup. */
export function emailUnavailable() {
  return authErrorResponse(AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE);
}

/** Maps each failing field path to its first issue message; issues without a path are keyed by ROOT_FIELD_KEY. */
function toFieldMessages(issues: z.ZodError['issues']): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : ROOT_FIELD_KEY;
    fields[key] ??= issue.message;
  }
  return fields;
}

/** Parses the JSON body with the schema; input that fails the schema becomes a 400 validation envelope with per-field messages. */
export async function parseAuthRequestBody<T>(
  request: Request,
  schema: z.ZodType<T>
): Promise<ParsedAuthBody<T>> {
  const body: unknown = await request.json().catch(() => null);
  const validated = schema.safeParse(body);

  if (!validated.success) {
    return {
      success: false,
      response: Response.json(
        {
          error: {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: validated.error.issues[0]?.message ?? 'Invalid input.',
            fields: toFieldMessages(validated.error.issues),
          },
        },
        { status: 400 }
      ),
    };
  }

  return { success: true, data: validated.data };
}

/** Sends a JSON body to Better Auth on the same URL, keeping the caller's headers. */
export function forwardAuthRequest(request: Request, authHandler: AuthHandler, body: object) {
  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  headers.delete('Content-Length');

  return authHandler(
    new Request(request.url, {
      method: request.method,
      body: JSON.stringify(body),
      headers,
    })
  );
}

/** Validates the JSON body, forwards only the parsed fields, and normalises any upstream failure into the auth error envelope. */
export async function validateAndHandleAuthRequest<T extends object>(
  request: Request,
  authHandler: AuthHandler,
  schema: z.ZodType<T>,
  flow?: AuthResponseFlow
) {
  const parsed = await parseAuthRequestBody(request, schema);
  if (!parsed.success) {
    return parsed.response;
  }

  const response = await forwardAuthRequest(request, authHandler, parsed.data);
  return normalizeAuthResponse(response, flow);
}
