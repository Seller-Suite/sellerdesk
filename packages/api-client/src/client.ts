import type { AppType } from '@repo/api';
import { hc } from 'hono/client';

import { createAuthenticatedFetch, type ApiAuthOptions } from './authenticatedFetch';

export type ApiClient = ReturnType<typeof hc<AppType>>;

export type ApiClientOptions = {
  /** Underlying fetch implementation; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Session transport: cookies on every request and a hook for 401 responses. */
  auth?: ApiAuthOptions;
};

// Builds the typed Hono client, wrapping fetch with the session transport when auth options are given.
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}): ApiClient {
  const fetchImplementation = options.auth
    ? createAuthenticatedFetch(options.auth, options.fetch)
    : options.fetch;

  return hc<AppType>(baseUrl, fetchImplementation ? { fetch: fetchImplementation } : undefined);
}
