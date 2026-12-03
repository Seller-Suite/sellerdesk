import type { RateLimiter } from '../../../rateLimit/types';
import {
  OTP_ATTEMPT_RULE,
  OTP_ATTEMPT_SCOPE,
  OTP_COOLDOWN_SCOPE,
  OTP_HOURLY_SEND_RULE,
  OTP_RESEND_RULE,
  OTP_SEND_SCOPE,
} from './constants';
import type { OtpPurpose } from './types';

/** Builds the limiter key for one address and purpose, so each purpose has its own cooldown and budget. */
export function buildOtpLimitKey(purpose: OtpPurpose, email: string) {
  return `${purpose}:${email}`;
}

/** Creates the per-address resend cooldown and code-attempt budget on top of the shared rate limiter. */
export function createOtpGuards(rateLimiter: RateLimiter) {
  return {
    /** Reserves the next code request for an address; a blocked call reports the remaining cooldown. */
    reserveResend(purpose: OtpPurpose, email: string) {
      return rateLimiter.consume(
        OTP_COOLDOWN_SCOPE,
        buildOtpLimitKey(purpose, email),
        OTP_RESEND_RULE
      );
    },

    /** Counts one code email against the hourly cap; a blocked call reports when the hour resets. Each purpose has its own budget. */
    reserveHourlySend(purpose: OtpPurpose, email: string) {
      return rateLimiter.consume(
        OTP_SEND_SCOPE,
        buildOtpLimitKey(purpose, email),
        OTP_HOURLY_SEND_RULE
      );
    },

    /** Counts one code entry; once the budget is exceeded the address is locked for the full lockout. */
    reserveAttempt(purpose: OtpPurpose, email: string) {
      return rateLimiter.consume(
        OTP_ATTEMPT_SCOPE,
        buildOtpLimitKey(purpose, email),
        OTP_ATTEMPT_RULE
      );
    },

    /** Returns one attempt that a correct code check did not use, so only wrong guesses count toward the lockout. */
    releaseAttempt(purpose: OtpPurpose, email: string) {
      return rateLimiter.refund(
        OTP_ATTEMPT_SCOPE,
        buildOtpLimitKey(purpose, email),
        OTP_ATTEMPT_RULE
      );
    },
  };
}

export type OtpGuards = ReturnType<typeof createOtpGuards>;
