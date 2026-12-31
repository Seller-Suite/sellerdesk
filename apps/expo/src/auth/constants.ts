import { AUTH_ERROR_CODES, socialProviders } from '@repo/contracts';
import type { AuthActionError } from '@repo/auth';

/** Route paths for the auth flow; each one matches a screen file in src/app/(auth). */
export const AUTH_ROUTES = {
  SIGN_IN: '/sign-in',
  /** Where a signed-in seller with a workspace lands: the Unified Inbox. */
  WORKSPACE_HOME: '/inbox',
} as const;

/** Fills the space under the header so the auth stack's bottom safe-area edge bounds every auth screen. */
export const AUTH_STACK_FILL_STYLE = { flex: 1 } as const;

/** Platform where the paste action is not offered, because browsers gate clipboard reads behind a permission prompt. */
export const PASTE_UNAVAILABLE_PLATFORM = 'web';

/** Message shown when a transport failure leaves the outcome uncertain. */
export const NETWORK_ERROR_MESSAGE =
  'Unable to connect. Check your internet connection and try again.';

/** Notice shown on sign-in when a social sign-in redirects back with an error. */
export const SOCIAL_SIGN_IN_FAILED_MESSAGE =
  'Could not finish social sign-in. Try again or use your email.';

/** Error returned for an uncertain transport outcome; the server may have received the request. */
export const NETWORK_FAILURE_ERROR: AuthActionError = {
  code: AUTH_ERROR_CODES.NETWORK_ERROR,
  message: NETWORK_ERROR_MESSAGE,
};

/** Query keys for auth data; the provider list is public, so it is not scoped to a user. */
export const AUTH_QUERY_KEYS = {
  socialProviders: ['auth', 'providers'] as const,
} as const;

/** Providers assumed available until the API answers (or while it is unreachable), so an early tap attempts sign-in and shows the real outcome instead of a false "not available" message. */
export const UNVERIFIED_SOCIAL_PROVIDERS = socialProviders;
