import type { AppType } from '@repo/api';
import { ORDER_CONTRACT_ACCEPT_VALUE, ORDER_CONTRACT_PATH_PATTERN } from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch, type ApiAuthOptions } from './authenticatedFetch';

export type ApiClient = ReturnType<typeof hc<AppType>>;

export type ApiClientOptions = {
  /** Underlying fetch implementation; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Session transport: cookies on every request and a hook for 401 responses. */
  auth?: ApiAuthOptions;
};

// Wraps fetch so order requests say, in Accept, that they understand fulfilment methods; Accept is CORS-safelisted and an older server ignores it.
function withOrderContract(baseFetch?: typeof fetch): typeof fetch {
  return (input, init) => {
    const target = baseFetch ?? fetch;
    const url = input instanceof Request ? input.url : String(input);
    if (!ORDER_CONTRACT_PATH_PATTERN.test(new URL(url, 'http://localhost').pathname)) {
      return target(input, init);
    }
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (!headers.has('Accept')) {
      headers.set('Accept', ORDER_CONTRACT_ACCEPT_VALUE);
    }
    return target(input, { ...init, headers });
  };
}

// Builds the typed Hono client, wrapping fetch with the order contract and, when auth options are given, the session transport.
export function createApiClient(baseUrl: string, options: ApiClientOptions = {}): ApiClient {
  // Add the order contract before the authenticated wrapper so no downstream header
  // merge can restore a caller's retired Cookie from the original Request.
  const sessionFetch = options.auth
    ? createAuthenticatedFetch(options.auth, options.fetch)
    : options.fetch;

  return hc<AppType>(baseUrl, { fetch: withOrderContract(sessionFetch) });
}
