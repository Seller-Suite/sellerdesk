export const ADMIN_USERS_QUERY_KEY = ['admin', 'users'] as const;

/** Figma copy shown when a request fails before reaching the API; replaces the shared NETWORK_ERROR text. */
export const AUTH_NETWORK_ERROR_MESSAGE =
  'Unable to connect. Check your internet connection and try again.';

export const ADMIN_USERS_COPY = {
  denied: 'Administrator access required.',
  failed: 'Could not load users.',
} as const;
