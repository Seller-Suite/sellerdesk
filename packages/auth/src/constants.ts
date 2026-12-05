export const ADMIN_USERS_QUERY_KEY = ['admin', 'users'] as const;

/** Figma copy shown when a request fails before reaching the API; replaces the shared NETWORK_ERROR text. */
export const AUTH_NETWORK_ERROR_MESSAGE =
  'Unable to connect. Check your internet connection and try again.';

/** Hint announced on links whose destination pages are not built yet. */
export const COMING_SOON_HINT = 'Coming soon';

/** Figma copy for the wrong email or password banner on sign-in. */
export const INVALID_CREDENTIALS_MESSAGE = 'The email or password is incorrect. Please try again.';

/** Copy shown on the reset form when the code has expired or is wrong. */
export const RESET_CODE_INVALID_MESSAGE =
  'This code has expired or is not correct. Go back and request a new code.';
