import { LOCKOUT_SECONDS, RESEND_COOLDOWN_SECONDS } from '@repo/contracts';

import {
  OTP_ATTEMPT_RULE,
  OTP_ATTEMPT_SCOPE,
  OTP_COOLDOWN_SCOPE,
  OTP_HOURLY_SEND_LIMIT,
  OTP_HOURLY_SEND_RULE,
  OTP_MAX_ATTEMPTS,
  OTP_PURPOSE,
  OTP_RESEND_RULE,
  OTP_SEND_SCOPE,
} from '../../../../src/modules/auth/otp/constants';
import { buildOtpLimitKey, createOtpGuards } from '../../../../src/modules/auth/otp/guards';
import type {
  RateLimiter,
  RateLimitDecision,
  RateLimitRule,
} from '../../../../src/rateLimit/types';
import { createMemoryRateLimiter } from '../../../utils/memoryRateLimiter';

const email = 'asha@example.com';

/** Builds a limiter that allows every request and records each call for inspection. */
function recordingLimiter() {
  const consume = jest.fn<Promise<RateLimitDecision>, [string, string, RateLimitRule]>(
    async () => ({ allowed: true, retryAfter: null })
  );
  const refund = jest.fn<Promise<void>, [string, string, RateLimitRule]>(async () => undefined);
  const limiter: RateLimiter = { consume, refund };
  return { consume, refund, limiter };
}

describe('OTP limit policies', () => {
  it('match the contract timings: a 30-second resend cooldown and a lockout after five wrong attempts', () => {
    expect(OTP_RESEND_RULE).toEqual({ window: RESEND_COOLDOWN_SECONDS, max: 1 });
    expect(OTP_ATTEMPT_RULE).toEqual({
      window: LOCKOUT_SECONDS,
      max: OTP_MAX_ATTEMPTS,
      blockSeconds: LOCKOUT_SECONDS,
    });
    expect(OTP_MAX_ATTEMPTS).toBe(5);
  });

  it('cap code emails at five per purpose and address in each hour', () => {
    expect(OTP_HOURLY_SEND_LIMIT).toBe(5);
    expect(OTP_HOURLY_SEND_RULE).toEqual({ window: 3600, max: 5 });
  });
});

describe('buildOtpLimitKey', () => {
  it('combines the purpose and the address so each purpose has its own budget', () => {
    expect(buildOtpLimitKey(OTP_PURPOSE.PASSWORD_RECOVERY, email)).toBe(`forget-password:${email}`);
    expect(buildOtpLimitKey(OTP_PURPOSE.EMAIL_VERIFICATION, email)).toBe(
      `email-verification:${email}`
    );
  });
});

describe('createOtpGuards', () => {
  it('reserves a resend under the cooldown scope with the resend rule', async () => {
    const { consume, limiter } = recordingLimiter();

    await createOtpGuards(limiter).reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email);

    expect(consume).toHaveBeenCalledWith(
      OTP_COOLDOWN_SCOPE,
      `email-verification:${email}`,
      OTP_RESEND_RULE
    );
  });

  it('counts a code email under the send scope with the hourly rule', async () => {
    const { consume, limiter } = recordingLimiter();

    await createOtpGuards(limiter).reserveHourlySend(OTP_PURPOSE.EMAIL_VERIFICATION, email);

    expect(consume).toHaveBeenCalledWith(
      OTP_SEND_SCOPE,
      `email-verification:${email}`,
      OTP_HOURLY_SEND_RULE
    );
  });

  it('counts a code entry under the attempt scope with the lockout rule', async () => {
    const { consume, limiter } = recordingLimiter();

    await createOtpGuards(limiter).reserveAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, email);

    expect(consume).toHaveBeenCalledWith(
      OTP_ATTEMPT_SCOPE,
      `forget-password:${email}`,
      OTP_ATTEMPT_RULE
    );
  });

  it('returns a released attempt under the attempt scope with the lockout rule', async () => {
    const { refund, limiter } = recordingLimiter();

    await createOtpGuards(limiter).releaseAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, email);

    expect(refund).toHaveBeenCalledWith(
      OTP_ATTEMPT_SCOPE,
      `forget-password:${email}`,
      OTP_ATTEMPT_RULE
    );
  });

  it('lets a correct check hand back its attempt, so the lockout counts only wrong guesses', async () => {
    let now = 0;
    const guards = createOtpGuards(createMemoryRateLimiter(() => now));
    const purpose = OTP_PURPOSE.PASSWORD_RECOVERY;

    for (let index = 0; index < OTP_MAX_ATTEMPTS; index += 1) {
      await guards.reserveAttempt(purpose, email);
    }
    await guards.releaseAttempt(purpose, email);

    expect(await guards.reserveAttempt(purpose, email)).toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(await guards.reserveAttempt(purpose, email)).toEqual({
      allowed: false,
      retryAfter: LOCKOUT_SECONDS,
    });
  });

  it('allows one code request per cooldown for each address and purpose', async () => {
    let now = 0;
    const guards = createOtpGuards(createMemoryRateLimiter(() => now));

    expect(await guards.reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email)).toEqual({
      allowed: true,
      retryAfter: null,
    });
    expect(await guards.reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email)).toEqual({
      allowed: false,
      retryAfter: RESEND_COOLDOWN_SECONDS,
    });
    expect(await guards.reserveResend(OTP_PURPOSE.PASSWORD_RECOVERY, email)).toEqual({
      allowed: true,
      retryAfter: null,
    });

    now += RESEND_COOLDOWN_SECONDS * 1000;
    expect(await guards.reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email)).toEqual({
      allowed: true,
      retryAfter: null,
    });
  });

  it('locks an address for the full lockout after five wrong attempts, without touching other addresses', async () => {
    let now = 0;
    const guards = createOtpGuards(createMemoryRateLimiter(() => now));
    const attempt = (address: string) =>
      guards.reserveAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, address);

    for (let index = 0; index < OTP_MAX_ATTEMPTS; index += 1) {
      expect(await attempt(email)).toEqual({ allowed: true, retryAfter: null });
    }
    expect(await attempt(email)).toEqual({ allowed: false, retryAfter: LOCKOUT_SECONDS });
    expect(await attempt('ravi@example.com')).toEqual({ allowed: true, retryAfter: null });

    now += (LOCKOUT_SECONDS - 1) * 1000;
    expect(await attempt(email)).toEqual({ allowed: false, retryAfter: 1 });

    now += 1000;
    expect(await attempt(email)).toEqual({ allowed: true, retryAfter: null });
  });

  it('refuses the sixth code email in an hour, reports the time until the hour resets, and keeps each purpose separate', async () => {
    let now = 0;
    const guards = createOtpGuards(createMemoryRateLimiter(() => now));
    const send = (purpose: (typeof OTP_PURPOSE)[keyof typeof OTP_PURPOSE]) =>
      guards.reserveHourlySend(purpose, email);

    for (let index = 0; index < OTP_HOURLY_SEND_LIMIT; index += 1) {
      expect(await send(OTP_PURPOSE.EMAIL_VERIFICATION)).toEqual({
        allowed: true,
        retryAfter: null,
      });
    }
    now += 600 * 1000;
    expect(await send(OTP_PURPOSE.EMAIL_VERIFICATION)).toEqual({
      allowed: false,
      retryAfter: 3000,
    });
    expect(await send(OTP_PURPOSE.PASSWORD_RECOVERY)).toEqual({ allowed: true, retryAfter: null });

    now += 3000 * 1000;
    expect(await send(OTP_PURPOSE.EMAIL_VERIFICATION)).toEqual({ allowed: true, retryAfter: null });
  });
});
