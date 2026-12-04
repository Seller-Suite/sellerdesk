/** Domain suffix reserved by RFC 2606 for addresses that can never receive mail. */
export const UNDELIVERABLE_EMAIL_SUFFIX = '.invalid';

/** Number of digits in an email verification or password recovery code. */
export const OTP_LENGTH = 6;

/** Seconds a verification or recovery code remains valid after it is issued. */
export const OTP_EXPIRY_SECONDS = 10 * 60;

/** Seconds a person must wait before a new code can be requested for the same address. */
export const RESEND_COOLDOWN_SECONDS = 30;

/** Seconds an address stays locked after too many wrong code attempts. */
export const LOCKOUT_SECONDS = 15 * 60;

/** Minimum password length, counted in characters. */
export const MIN_PASSWORD_LENGTH = 8;

/** Maximum password length, counted in characters. */
export const MAX_PASSWORD_LENGTH = 128;
