import type { CodeVerification } from '../hooks/useCodeVerification';

import type { VerifyEmailContentKey } from './constants';

// Picks the verify-email frame for the code form state; including the expired, incorrect, and throttled states.
export function resolveVerifyEmailContentKey(
  verification: Pick<CodeVerification, 'lockout' | 'status'>
): VerifyEmailContentKey {
  if (verification.lockout) return 'verifyEmailTooManyAttempts';
  if (verification.status === 'incorrect') return 'verifyEmailIncorrectCode';
  if (verification.status === 'expired') return 'verifyEmailCodeExpired';
  return 'verifyEmail';
}
