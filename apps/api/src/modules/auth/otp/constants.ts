import { LOCKOUT_SECONDS, RESEND_COOLDOWN_SECONDS } from '@repo/contracts';

/** Code-entry attempts allowed per address and purpose within one lockout window. */
export const OTP_MAX_ATTEMPTS = 5;

/** Code emails one address may receive per purpose in each hour; a sign-up's first code counts toward it. */
export const OTP_HOURLY_SEND_LIMIT = 5;

/** Purposes a code can serve; the values match the types Better Auth's email-otp plugin uses. */
export const OTP_PURPOSE = {
  EMAIL_VERIFICATION: 'email-verification',
  EMAIL_CHANGE: 'change-email',
  PASSWORD_RECOVERY: 'forget-password',
} as const;

export const OTP_COOLDOWN_SCOPE = 'auth-otp-cooldown';
export const OTP_ATTEMPT_SCOPE = 'auth-otp-attempt';
export const OTP_SEND_SCOPE = 'auth-otp-send';

/** Label mixed into every stored code hash, so the server key only ever produces hashes for email codes. */
export const OTP_HASH_CONTEXT = 'sellerdesk:email-otp';

/** Better Auth's error body for a wrong or unusable code; BETTER_AUTH_ERROR_CODES maps INVALID_OTP to INVALID_CODE. */
export const OTP_INVALID_ERROR = { code: 'INVALID_OTP', message: 'Invalid OTP' } as const;

/** One code request per address and purpose every RESEND_COOLDOWN_SECONDS. */
export const OTP_RESEND_RULE = { window: RESEND_COOLDOWN_SECONDS, max: 1 } as const;

/** Up to OTP_HOURLY_SEND_LIMIT code emails per address and purpose in one hour, on top of the resend cooldown. */
export const OTP_HOURLY_SEND_RULE = { window: 60 * 60, max: OTP_HOURLY_SEND_LIMIT } as const;

/** Wrong guesses beyond OTP_MAX_ATTEMPTS lock the address for the full LOCKOUT_SECONDS. */
export const OTP_ATTEMPT_RULE = {
  window: LOCKOUT_SECONDS,
  max: OTP_MAX_ATTEMPTS,
  blockSeconds: LOCKOUT_SECONDS,
} as const;
