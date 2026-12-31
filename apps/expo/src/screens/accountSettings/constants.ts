import { AUTH_ERROR_CODES } from '@repo/contracts';

/** Visible copy for the account email verification flow. */
export const ACCOUNT_EMAIL_STRINGS = {
  title: 'Account email',
  invalidEmail: 'Enter a valid email address.',
  signedOut: 'Sign in to manage your email address.',
  sessionUnavailable: 'Could not check your session.',
  checkingSession: 'Checking your session…',
  confirming: 'Confirming your email address…',
  verifiedAnnouncement: 'Your email address is verified.',
  unconfirmed: 'We could not confirm the update yet. Check again to refresh your account.',
} as const;

/** Phases of one send, verify or session-confirmation step; only one runs at a time. */
export const FLOW_PHASE = {
  IDLE: 'idle',
  SENDING: 'sending',
  VERIFYING: 'verifying',
  CONFIRMING: 'confirming',
  UNCONFIRMED: 'unconfirmed',
} as const;

/** Phases in which the server may already have applied a change, so no edit or new write is allowed until the session reports it. */
export const RECONCILING_PHASES: readonly string[] = [
  FLOW_PHASE.VERIFYING,
  FLOW_PHASE.CONFIRMING,
  FLOW_PHASE.UNCONFIRMED,
];

/** Refusal codes that, with a 4xx status, prove the server applied nothing, so a new attempt is safe. */
export const DEFINITIVE_REJECTION_CODES: readonly string[] = [
  AUTH_ERROR_CODES.INVALID_CODE,
  AUTH_ERROR_CODES.CODE_EXPIRED,
  AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
  AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED,
];
