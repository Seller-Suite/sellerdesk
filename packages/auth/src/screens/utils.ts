import type { CodeVerification } from '../hooks/useCodeVerification';

import type { AuthContentKey, VerifyEmailContentKey } from './constants';

/** Picks the Figma frame that matches the code form: lockout, wrong code, expired code, or the screen's default frame. */
export function resolveCodeEntryContentKey(
  verification: Pick<CodeVerification, 'lockout' | 'status'>,
  defaultKey: AuthContentKey
): AuthContentKey {
  if (verification.lockout) return 'tooManyAttempts';
  if (verification.status === 'incorrect') return 'incorrectCode';
  if (verification.status === 'expired') return 'codeExpired';
  return defaultKey;
}

// Picks the verify-email frame for the code form state; its expired, incorrect and throttled frames are kept apart from the recovery-code page.
export function resolveVerifyEmailContentKey(
  verification: Pick<CodeVerification, 'lockout' | 'status'>
): VerifyEmailContentKey {
  if (verification.lockout) return 'verifyEmailTooManyAttempts';
  if (verification.status === 'incorrect') return 'verifyEmailIncorrectCode';
  if (verification.status === 'expired') return 'verifyEmailCodeExpired';
  return 'verifyEmail';
}
