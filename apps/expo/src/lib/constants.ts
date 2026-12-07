import { AUTH_ERROR_CODES, AUTH_ERROR_MESSAGES } from '@repo/contracts';

/** Longest wait for the refreshed session before a completed sign-in is reported as unconfirmed. */
export const SESSION_CONFIRMATION_TIMEOUT_MS = 8000;

/** Result shape for a sign-in whose cookie was saved but whose session could not be read back. */
export const SESSION_NOT_CONFIRMED_ERROR = {
  data: null,
  error: {
    status: 0,
    statusText: 'SESSION_NOT_CONFIRMED',
    message: 'Signed in, but the session could not be confirmed.',
    // The API envelope the auth error mapper reads, so the person sees a connection message instead of a generic failure.
    error: {
      code: AUTH_ERROR_CODES.NETWORK_ERROR,
      message: AUTH_ERROR_MESSAGES[AUTH_ERROR_CODES.NETWORK_ERROR],
    },
  },
} as const;
