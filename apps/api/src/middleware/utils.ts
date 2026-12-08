import type { ApiErrorCode } from '@repo/contracts';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ZodError } from 'zod';

import { MAX_ERROR_CAUSE_DEPTH, ROOT_FIELD_KEY, SAFE_ERROR_CATEGORIES } from './constants';
import type { ApiErrorDetails } from './types';

/** Reads only allowlisted error codes from the error and a bounded cause chain. */
export function getErrorDiagnostic(error: unknown) {
  let cause = error;
  for (
    let depth = 0;
    depth < MAX_ERROR_CAUSE_DEPTH && cause && typeof cause === 'object';
    depth += 1
  ) {
    if ('code' in cause && typeof cause.code === 'string') {
      const category = SAFE_ERROR_CATEGORIES.get(cause.code);
      if (category) {
        return { category, code: cause.code };
      }
    }
    cause = 'cause' in cause ? cause.cause : undefined;
  }
  return { category: 'unexpected' };
}

/** Builds the standard error envelope; `fields` carries per-field messages and `details` carries non-sensitive values, each added only when given. */
export function jsonError(
  c: Context,
  status: ContentfulStatusCode,
  code: ApiErrorCode,
  message: string,
  fields?: Record<string, string>,
  details?: ApiErrorDetails
) {
  return c.json(
    { error: { code, message, ...(fields && { fields }), ...(details && { details }) } },
    status
  );
}

/** Maps each failing field path to its first issue message; issues without a path use ROOT_FIELD_KEY. */
export function toFieldMessages(issues: ZodError['issues']): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : ROOT_FIELD_KEY;
    fields[key] ??= issue.message;
  }
  return fields;
}
