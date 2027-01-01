import type { AppType } from '@repo/api';
import { ORDER_CONTRACT_ACCEPT_VALUE, ORDER_CONTRACT_PATH_PATTERN } from '@repo/contracts';
import { hc } from 'hono/client';

import { createAuthenticatedFetch, type ApiAuthOptions } from './authenticatedFetch';

export type ApiClient = ReturnType<typeof hc<AppType>>;

// Keep only factory configuration, weakly keyed by the actual typed client. A scoped
// child never needs credentials or a replacement fetch from the caller.
const sources = new WeakMap<ApiClient, { baseUrl: string; options: ApiClientOptions }>();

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

  const client = hc<AppType>(baseUrl, { fetch: withOrderContract(sessionFetch) });
  sources.set(client, { baseUrl, options });
  return client;
}

/** A private opening gets its own client, retaining the original auth and fetch.
 * Both the session's captured authority and this exact opening must remain live.
 * An unknown/non-factory transport is not guessed or replaced. */
export function createScopedApiClient(
  parent: ApiClient,
  isCurrent: () => boolean
): ApiClient | null {
  const source = sources.get(parent);
  if (!source) return null;
  const { options, baseUrl } = source;
  const retire = () => {
    const error = new Error('Request aborted');
    error.name = 'AbortError';
    return error;
  };
  const actualFetch = options.fetch ?? fetch;
  const guardedFetch: typeof fetch = async (input, init) => {
    if (!isCurrent()) throw retire();
    const response = await actualFetch(input, init);
    if (!isCurrent()) {
      // Only a concrete refusal may outlive a request opening. Never decode its
      // private body, and never treat a late successful write as confirmed here.
      if ([401, 403, 404].includes(response.status))
        return new Response(null, { status: response.status });
      throw retire();
    }
    return response;
  };
  const auth = options.auth;
  return createApiClient(baseUrl, {
    fetch: guardedFetch,
    ...(auth
      ? {
          auth: {
            ...auth,
            captureRequestCurrent: () => {
              const parentCurrent = auth.captureRequestCurrent?.();
              return () =>
                isCurrent() && (!auth.captureRequestCurrent || parentCurrent?.() === true);
            },
          },
        }
      : {}),
  });
}
