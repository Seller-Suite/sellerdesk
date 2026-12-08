/** Session transport settings supplied by the app so this package stays free of app and platform imports. */
export type ApiAuthOptions = {
  /** True when the browser manages the session cookie; false when the app attaches it by hand. */
  usesBrowserCookies: boolean;
  /** Returns the stored session cookie header value on native, or nothing when signed out. */
  getCookie?: () => Promise<string | null | undefined> | string | null | undefined;
  /** Called after a 401 response so the app can re-check its session; concurrent 401s share one call. */
  onUnauthorized?: () => Promise<unknown> | unknown;
};

// Wraps fetch so web sends browser cookies, native sends the stored session cookie, and a 401 re-checks the session once at a time.
export function createAuthenticatedFetch(
  options: ApiAuthOptions,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  let pendingSessionCheck: Promise<void> | null = null;

  // Runs the session re-check hook once while other 401 responses wait on the same call.
  const checkSessionOnce = (): Promise<void> => {
    if (!pendingSessionCheck) {
      pendingSessionCheck = Promise.resolve()
        .then(() => options.onUnauthorized?.())
        .then(
          () => undefined,
          () => undefined
        )
        .finally(() => {
          pendingSessionCheck = null;
        });
    }

    return pendingSessionCheck;
  };

  // Sends the request with the right credentials for the platform and reacts to a 401 without replaying it.
  const authenticatedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    let response: Response;

    if (options.usesBrowserCookies) {
      response = await baseFetch(input, { ...init, credentials: 'include' });
    } else {
      const headers = new Headers(init?.headers);
      const cookie = await options.getCookie?.();
      if (cookie) headers.set('Cookie', cookie);
      response = await baseFetch(input, { ...init, headers, credentials: 'omit' });
    }

    if (response.status === 401) await checkSessionOnce();

    return response;
  };

  return authenticatedFetch as typeof fetch;
}
