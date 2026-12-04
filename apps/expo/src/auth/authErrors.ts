import type { AuthActionError } from '@repo/auth';
import {
  AUTH_ERROR_CODES,
  AUTH_ERROR_MESSAGES,
  AUTH_VALIDATION_ERROR_CODE,
  authErrorBodySchema,
  type AuthErrorBody,
} from '@repo/contracts';

/** Reads the code, message and retry delay from an unknown error without trusting its shape. */
function readErrorBody(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;

  return {
    code: 'code' in error ? error.code : undefined,
    message: 'message' in error ? error.message : undefined,
    retryAfterSeconds: 'retryAfterSeconds' in error ? error.retryAfterSeconds : undefined,
  };
}

/** Keeps the server message and retry delay of a validated error body, mapping request validation to UNKNOWN. */
function fromErrorBody(body: AuthErrorBody): AuthActionError {
  // Request validation has no client-side code, so it surfaces as UNKNOWN with the server's own message.
  const code = body.code === AUTH_VALIDATION_ERROR_CODE ? AUTH_ERROR_CODES.UNKNOWN : body.code;
  if (body.retryAfterSeconds === undefined) return { code, message: body.message };

  return { code, message: body.message, retryAfterSeconds: body.retryAfterSeconds };
}

/** Converts an error from the auth client into an AuthActionError; a body that fails the contract becomes UNKNOWN. */
export function toAuthActionError(error: unknown): AuthActionError {
  const parsed = authErrorBodySchema.safeParse(readErrorBody(error));
  if (!parsed.success) {
    return { code: AUTH_ERROR_CODES.UNKNOWN, message: AUTH_ERROR_MESSAGES.UNKNOWN };
  }

  return fromErrorBody(parsed.data);
}
