import { AUTH_ERROR_CODES, UNDELIVERABLE_EMAIL_SUFFIX, type AuthErrorCode } from '@repo/contracts';

import type { AuthMailKind } from '../mail/types';

export const AUTH_BASE_PATH = '/api/auth';
export const AUTH_BODY_LIMIT = 10 * 1024;

export const PATHS = {
  SIGN_IN_CODE: '/sign-in/email-otp',
  SIGN_IN_SOCIAL: '/sign-in/social',
  LINK_SOCIAL: '/link-social',
  SEND_VERIFICATION_CODE: '/email-otp/send-verification-otp',
  VERIFY_EMAIL_CODE: '/email-otp/verify-email',
  REQUEST_EMAIL_CHANGE: '/email-otp/request-email-change',
  CONFIRM_EMAIL_CHANGE: '/email-otp/change-email',
  UPDATE_USER: '/update-user',
} as const;

// Placeholder addresses sit under the reserved undeliverable suffix, so they can never receive mail.
export const FACEBOOK_PLACEHOLDER_EMAIL_DOMAIN = `facebook${UNDELIVERABLE_EMAIL_SUFFIX}`;
export const AUTH_CLIENT_IP_HEADER = 'x-sellerdesk-client-ip';
export const AUTH_APP_NAME = 'SellerDesk';

/** Endpoints SellerDesk does not offer: retired password flows and unused OTP or link endpoints. */
export const DISABLED_AUTH_PATHS = [
  '/is-username-available',
  '/send-verification-email',
  '/verify-email',
  '/request-password-reset',
  '/reset-password',
  '/forget-password/email-otp',
  '/sign-up/email',
  '/sign-in/email',
  '/sign-in/username',
  '/change-password',
  '/set-password',
  '/email-otp/request-password-reset',
  '/email-otp/check-verification-otp',
  '/email-otp/reset-password',
  '/change-email',
  '/delete-user/callback',
];

/** Maps each email-otp purpose that Better Auth issues to the mail kind it should trigger. */
export const OTP_MAIL_KINDS: Partial<Record<string, AuthMailKind>> = {
  'email-verification': 'verification',
  'change-email': 'verification',
  'sign-in': 'signIn',
};

export const MAX_USERNAME_LENGTH = 40;
export const USERNAME_PREFIX_LENGTH = 10;
export const USERNAME_SUFFIX_LENGTH = 24;
export const DEFAULT_USERNAME_PREFIX = 'user';
export const DEFAULT_DISPLAY_NAME = 'SellerDesk user';
export const MAX_DISPLAY_NAME_LENGTH = 100;

/** Better Auth error codes that SellerDesk translates into its own auth error codes. */
export const BETTER_AUTH_ERROR_CODES: Readonly<Record<string, AuthErrorCode>> = {
  INVALID_OTP: AUTH_ERROR_CODES.INVALID_CODE,
  OTP_EXPIRED: AUTH_ERROR_CODES.CODE_EXPIRED,
  TOO_MANY_ATTEMPTS: AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS,
  EMAIL_NOT_VERIFIED: AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED,
  USER_ALREADY_EXISTS: AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED,
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED,
};

/** HTTP status returned for each SellerDesk auth error code. */
export const AUTH_ERROR_STATUS: Record<AuthErrorCode, number> = {
  [AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED]: 409,
  [AUTH_ERROR_CODES.INVALID_CODE]: 400,
  [AUTH_ERROR_CODES.CODE_EXPIRED]: 400,
  [AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS]: 429,
  [AUTH_ERROR_CODES.RESEND_TOO_SOON]: 429,
  [AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED]: 403,
  [AUTH_ERROR_CODES.AUTH_EMAIL_UNAVAILABLE]: 503,
  [AUTH_ERROR_CODES.NETWORK_ERROR]: 503,
  [AUTH_ERROR_CODES.UNKNOWN]: 500,
};

const RATE_LIMIT_WINDOW_SECONDS = 60;
const CODE_SEND_LIMIT = { window: RATE_LIMIT_WINDOW_SECONDS, max: 5 };
const CODE_VERIFY_LIMIT = { window: RATE_LIMIT_WINDOW_SECONDS, max: 10 };

export const ACCOUNT_LINKING = {
  enabled: true,
  requireLocalEmailVerified: true,
  allowDifferentEmails: false,
};

/** Per-IP limits for each auth endpoint; per-address cooldowns and attempt lockouts live in the OTP guards. */
export const AUTH_RATE_LIMIT = {
  enabled: true,
  window: RATE_LIMIT_WINDOW_SECONDS,
  max: 100,
  customRules: {
    [PATHS.SIGN_IN_CODE]: CODE_VERIFY_LIMIT,
    [PATHS.SEND_VERIFICATION_CODE]: CODE_SEND_LIMIT,
    [PATHS.VERIFY_EMAIL_CODE]: CODE_VERIFY_LIMIT,
    [PATHS.REQUEST_EMAIL_CHANGE]: CODE_SEND_LIMIT,
    [PATHS.CONFIRM_EMAIL_CHANGE]: CODE_VERIFY_LIMIT,
  },
} as const;
