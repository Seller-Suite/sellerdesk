import type { AuthErrorCode } from '@repo/contracts';

import type { AuthActionResult } from '../../src/types';

/** Successful action result used as the default answer for injected auth actions. */
export const SUCCESS_RESULT: AuthActionResult = { ok: true };

/** Builds a failed action result for an error code, with an optional retry window in seconds. */
export function failureResult(
  code: AuthErrorCode | 'NETWORK_ERROR',
  retryAfterSeconds?: number
): AuthActionResult {
  return { ok: false, error: { code, message: `${code} test failure`, retryAfterSeconds } };
}

/** Six-digit code used across code-entry tests. */
export const SAMPLE_CODE = '482916';

/** Email address used across screen tests; it is an example placeholder, not a real account. */
export const SAMPLE_EMAIL = 'asha@example.com';

/** Password that satisfies the shared password policy; a test value, not a real credential. */
export const SAMPLE_PASSWORD = 'Passw0rd1';
