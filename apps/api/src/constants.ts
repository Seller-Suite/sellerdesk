export const DEFAULT_WEB_ORIGIN = 'http://localhost:8081';

/** OAuth providers this API can configure; each is listed only when its credentials are set. */
export const OAUTH_PROVIDER_IDS = ['google', 'facebook'] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number];
