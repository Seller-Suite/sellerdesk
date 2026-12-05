import { z } from 'zod';

import { API_ERROR_CODES } from './apiErrors';

import { apiErrorSchema } from './auth';

/** Stable error codes returned by the API for authentication flows; each value is the lowercase snake_case of its key. */
export const AUTH_ERROR_CODES = {
  EMAIL_ALREADY_REGISTERED: 'email_already_registered',
  INVALID_CODE: 'invalid_code',
  CODE_EXPIRED: 'code_expired',
  TOO_MANY_ATTEMPTS: 'too_many_attempts',
  RESEND_TOO_SOON: 'resend_too_soon',
  INVALID_CREDENTIALS: 'invalid_credentials',
  EMAIL_NOT_VERIFIED: 'email_not_verified',
  AUTH_EMAIL_UNAVAILABLE: 'auth_email_unavailable',
  NETWORK_ERROR: 'network_error',
  UNKNOWN: 'unknown',
} as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];

/** Request-level code for input that fails the shared Zod schemas on the server; fields names the failing paths. */
export const AUTH_VALIDATION_ERROR_CODE = API_ERROR_CODES.VALIDATION_FAILED;

/**
 * Visible message for each auth error code; clients display these messages as written.
 * TOO_MANY_ATTEMPTS also covers short IP throttles, so its text states no duration; retryAfterSeconds carries the wait.
 */
export const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  [AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED]:
    'An account with this email already exists. Sign in or reset your password.',
  [AUTH_ERROR_CODES.INVALID_CODE]: 'That code is not correct. Check it and try again.',
  [AUTH_ERROR_CODES.CODE_EXPIRED]: 'That code has expired. Request a new one.',
  [AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS]: 'Too many attempts. Please wait and try again.',
  [AUTH_ERROR_CODES.RESEND_TOO_SOON]: 'Please wait before requesting another code.',
  [AUTH_ERROR_CODES.INVALID_CREDENTIALS]: 'Incorrect email or password.',
  [AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED]: 'Verify your email to continue.',
  [AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE]: 'Account email is unavailable right now.',
  [AUTH_ERROR_CODES.NETWORK_ERROR]: 'Check your connection and try again.',
  [AUTH_ERROR_CODES.UNKNOWN]: 'Something went wrong. Please try again.',
};

const authErrorCodeSchema = z.union([
  z.enum(AUTH_ERROR_CODES),
  z.literal(AUTH_VALIDATION_ERROR_CODE),
]);

/**
 * Error envelope returned by the auth endpoints: the shared API envelope narrowed to auth codes and string field errors.
 * retryAfterSeconds is present for throttled responses and fields for validation failures.
 */
export const authErrorEnvelopeSchema = apiErrorSchema.extend({
  error: apiErrorSchema.shape.error.extend({
    code: authErrorCodeSchema,
    fields: z.record(z.string(), z.string()).optional(),
  }),
});

export type AuthErrorEnvelope = z.infer<typeof authErrorEnvelopeSchema>;
