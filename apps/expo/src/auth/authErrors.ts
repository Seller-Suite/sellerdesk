import type { AuthActionError } from '@repo/auth';
import {
  AUTH_ERROR_CODES,
  AUTH_ERROR_MESSAGES,
  AUTH_VALIDATION_ERROR_CODE,
  authErrorEnvelopeSchema,
} from '@repo/contracts';

/**
 * Converts an error from the auth client into an AuthActionError. The client merges the API envelope into its error object
 * next to the HTTP status, so the envelope is validated from that object; anything else becomes UNKNOWN.
 */
export function toAuthActionError(error: unknown): AuthActionError {
  const parsed = authErrorEnvelopeSchema.safeParse(error);
  if (!parsed.success) {
    return {
      code: AUTH_ERROR_CODES.UNKNOWN,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.UNKNOWN],
    };
  }

  const { code, message, retryAfterSeconds } = parsed.data.error;
  // Request validation has no client-side code, so it surfaces as UNKNOWN with the server's own message.
  const clientCode = code === AUTH_VALIDATION_ERROR_CODE ? AUTH_ERROR_CODES.UNKNOWN : code;
  if (retryAfterSeconds === undefined) return { code: clientCode, message };

  return { code: clientCode, message, retryAfterSeconds };
}
