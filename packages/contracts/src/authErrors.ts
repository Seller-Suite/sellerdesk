import { z } from 'zod';

/** Stable error codes returned by the API for authentication flows. */
export const AUTH_ERROR_CODES = {
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',
  INVALID_CODE: 'INVALID_CODE',
  CODE_EXPIRED: 'CODE_EXPIRED',
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  RESEND_TOO_SOON: 'RESEND_TOO_SOON',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  AUTH_EMAIL_UNAVAILABLE: 'AUTH_EMAIL_UNAVAILABLE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  UNKNOWN: 'UNKNOWN',
} as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];

/** Request-level code for input that fails the shared Zod schemas on the server. */
export const AUTH_VALIDATION_ERROR_CODE = 'VALIDATION_ERROR';

/**
 * Visible message for each auth error code; clients display these messages as written.
 * TOO_MANY_ATTEMPTS also covers short IP throttles, so its text states no duration; retryAfterSeconds carries the wait.
 */
export const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  EMAIL_ALREADY_REGISTERED:
    'An account with this email already exists. Sign in or reset your password.',
  INVALID_CODE: 'That code is not correct. Check it and try again.',
  CODE_EXPIRED: 'That code has expired. Request a new one.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Please wait and try again.',
  RESEND_TOO_SOON: 'Please wait before requesting another code.',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  EMAIL_NOT_VERIFIED: 'Verify your email to continue.',
  AUTH_EMAIL_UNAVAILABLE: 'Account email is unavailable right now.',
  NETWORK_ERROR: 'Check your connection and try again.',
  UNKNOWN: 'Something went wrong. Please try again.',
};

/** Error body returned by the auth endpoints; retryAfterSeconds is present for throttled responses. */
export const authErrorBodySchema = z.object({
  code: z.union([z.enum(AUTH_ERROR_CODES), z.literal(AUTH_VALIDATION_ERROR_CODE)]),
  message: z.string(),
  retryAfterSeconds: z.number().int().positive().optional(),
});

export type AuthErrorBody = z.infer<typeof authErrorBodySchema>;
