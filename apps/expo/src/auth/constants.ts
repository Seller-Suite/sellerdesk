import { AUTH_ERROR_CODES, OTP_EXPIRY_SECONDS, socialProviders } from '@repo/contracts';
import type { AuthActionError } from '@repo/auth';

/** Route paths for the auth flow; each one matches a screen file in src/app/(auth). */
export const AUTH_ROUTES = {
  SIGN_IN: '/sign-in',
  SIGN_UP: '/sign-up',
  VERIFY_EMAIL: '/verify-email',
  FORGOT_PASSWORD: '/forgot-password',
  VERIFY_RECOVERY_CODE: '/verify-recovery-code',
  RESET_PASSWORD: '/reset-password',
  PASSWORD_UPDATED: '/password-updated',
  WORKSPACE_HOME: '/home',
} as const;

/** Fills the space under the header so the auth stack's bottom safe-area edge bounds every auth screen. */
export const AUTH_STACK_FILL_STYLE = { flex: 1 } as const;

/** Search parameter names; URLs carry only email addresses, flags and screen names, never codes or passwords. */
export const AUTH_PARAMS = {
  EMAIL: 'email',
  REQUEST_CODE: 'requestCode',
  FROM: 'from',
} as const;

/** Screens that open verify-email; sent in the from parameter so its Back action returns to the screen that opened it. */
export const VERIFY_EMAIL_ORIGINS = {
  SIGN_UP: 'sign-up',
  SIGN_IN: 'sign-in',
} as const;

/** Origin used when the from parameter is missing or not allowlisted; it matches the sign-up back label verify-email has always shown. */
export const DEFAULT_VERIFY_EMAIL_ORIGIN = VERIFY_EMAIL_ORIGINS.SIGN_UP;

/** Back target for each verify-email origin: the route its Back action replaces to, and the label its back link shows. */
export const VERIFY_EMAIL_BACK_TARGETS = {
  [VERIFY_EMAIL_ORIGINS.SIGN_UP]: { href: AUTH_ROUTES.SIGN_UP, label: 'Back to sign up' },
  [VERIFY_EMAIL_ORIGINS.SIGN_IN]: { href: AUTH_ROUTES.SIGN_IN, label: 'Back to sign in' },
} as const;

/** Value of the requestCode parameter that asks the verify-email step to send one fresh code. */
export const REQUEST_CODE_PARAM_VALUE = 'true';

/** Platform where the paste action is not offered, because browsers gate clipboard reads behind a permission prompt. */
export const PASTE_UNAVAILABLE_PLATFORM = 'web';

/** Message shown when a request never reaches the API. */
export const NETWORK_ERROR_MESSAGE =
  'Unable to connect. Check your internet connection and try again.';

/** Notice shown on sign-in when a social sign-in redirects back with an error. */
export const SOCIAL_SIGN_IN_FAILED_MESSAGE =
  'Could not finish social sign-in. Try again or use your email.';

/** Error returned for a request that failed before reaching the API. */
export const NETWORK_FAILURE_ERROR: AuthActionError = {
  code: AUTH_ERROR_CODES.NETWORK_ERROR,
  message: NETWORK_ERROR_MESSAGE,
};

/** Query keys for auth data; the provider list is public, so it is not scoped to a user. */
export const AUTH_QUERY_KEYS = {
  socialProviders: ['auth', 'providers'] as const,
} as const;

/** Lifetime of a recovery code kept in memory, matching the server-side code expiry. */
export const RECOVERY_CODE_LIFETIME_MS = OTP_EXPIRY_SECONDS * 1000;

/** Providers assumed available until the API answers (or while it is unreachable), so an early tap attempts sign-in and shows the real outcome instead of a false "not available" message. */
export const UNVERIFIED_SOCIAL_PROVIDERS = socialProviders;
