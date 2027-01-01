import { SESSION_RECHECK_TIMEOUT_MS } from './constants';

/** Session transport settings supplied by the app so this package stays free of app and platform imports. */
export type ApiAuthOptions = {
  /** True when the browser manages the session cookie; false when the app attaches it by hand. */
  usesBrowserCookies: boolean;
  /** Returns the stored session cookie header value on native, or nothing when signed out. */
  getCookie?: () => Promise<string | null | undefined> | string | null | undefined;
  /** Called after a 401 so the app can re-check its session; concurrent 401s share one call, abandoned after SESSION_RECHECK_TIMEOUT_MS. */
  onUnauthorized?: () => Promise<unknown> | unknown;
  /** Optional stable registration captured before credentials/dispatch; never fall back to a newer callback. */
  captureUnauthorized?: () => (() => Promise<unknown> | unknown) | undefined;
  /** Captures the exact authority opening for this request, before credentials/dispatch. */
  captureRequestCurrent?: () => () => boolean;
};

/** A private per-request dispatch predicate. It is never sent as a header or response policy. */
const requestDispatchGuards = new WeakMap<AbortSignal, () => boolean>();

/** Register only on a unique request signal, before invoking the typed client. */
export function registerRequestDispatchGuard(signal: AbortSignal, isCurrent: () => boolean) {
  if (requestDispatchGuards.has(signal)) throw new Error('Request guard already registered.');
  requestDispatchGuards.set(signal, isCurrent);
  return () => {
    if (requestDispatchGuards.get(signal) === isCurrent) requestDispatchGuards.delete(signal);
  };
}

// Rejects with a timeout error when the work has not settled within timeoutMs, and always clears its timer.
function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Operation exceeded ${timeoutMs} ms`)), timeoutMs);
  });

  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

// Combines a Request input's headers with init headers, letting init headers win on conflicts.
function mergeRequestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));

  return headers;
}

/** Reports cancellation without depending on native AbortSignal.reason or throwIfAborted support. */
function requestAborted(): Error {
  const error = new Error('Request aborted');
  error.name = 'AbortError';
  return error;
}

/** Retains only the authoritative HTTP refusal status when a caller has retired. */
function retiredRefusal(response: Response): Response {
  return new Response(null, { status: response.status });
}

/** Checks the effective request signal before reading credentials or dispatching a request. */
function requireActiveRequest(signal?: AbortSignal | null) {
  if (signal?.aborted) throw requestAborted();
}

/** Lets an abandoned request stop waiting even if a credential lookup or transport ignores cancellation. */
function waitForRequest<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work;
  let onAbort: () => void = () => undefined;
  return new Promise<T>((resolve, reject) => {
    onAbort = () => reject(requestAborted());
    signal.addEventListener('abort', onAbort, { once: true });
    // Observe both outcomes even after cancellation, so a late rejection is never unhandled.
    work.then(resolve, reject);
    if (signal.aborted) onAbort();
  }).finally(() => signal.removeEventListener('abort', onAbort));
}

// Wraps fetch so web sends browser cookies, native sends the stored session cookie, and a 401 re-checks the session once at a time.
export function createAuthenticatedFetch(
  options: ApiAuthOptions,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  const pendingSessionChecks = new Map<() => Promise<unknown> | unknown, Promise<void>>();

  // Runs the session re-check hook once, bounded by a deadline, while other 401 responses wait on the same call.
  const checkSessionOnce = (
    onUnauthorized: (() => Promise<unknown> | unknown) | undefined,
    scopeCurrent: () => boolean
  ): Promise<void> => {
    if (!onUnauthorized) return Promise.resolve();
    const existing = pendingSessionChecks.get(onUnauthorized);
    if (existing) return existing;
    const pending = withDeadline(
      Promise.resolve().then(() => {
        return scopeCurrent() ? onUnauthorized() : undefined;
      }),
      SESSION_RECHECK_TIMEOUT_MS
    )
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        if (pendingSessionChecks.get(onUnauthorized) === pending)
          pendingSessionChecks.delete(onUnauthorized);
      });
    pendingSessionChecks.set(onUnauthorized, pending);
    return pending;
  };

  // Sends only current session credentials, bypasses caches and reacts to a current 401 without replaying it.
  const authenticatedFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    // Fetch treats an explicit null override as detached from the Request's inherited signal.
    const signal =
      init?.signal !== undefined
        ? init.signal
        : input instanceof Request
          ? input.signal
          : undefined;
    requireActiveRequest(signal);
    const dispatchGuard = signal ? requestDispatchGuards.get(signal) : undefined;
    const capturedCurrent = options.captureRequestCurrent?.();
    const scopeCurrent = () =>
      options.captureRequestCurrent ? capturedCurrent?.() === true : true;
    const requireCurrentRequest = () => {
      requireActiveRequest(signal);
      if (!scopeCurrent() || (dispatchGuard && !dispatchGuard())) throw requestAborted();
    };
    requireCurrentRequest();
    // Capture the registration before a native credential await or the real request, never at response time.
    const onUnauthorized = options.captureUnauthorized
      ? options.captureUnauthorized()
      : options.onUnauthorized;
    const headers = mergeRequestHeaders(input, init);
    // A reused Request or caller-supplied init must not carry an earlier account's Cookie.
    // Web uses the browser cookie jar; native attaches only the current value from the host.
    headers.delete('Cookie');
    if (!options.usesBrowserCookies) {
      let cookie: string | null | undefined;
      try {
        cookie = await waitForRequest(Promise.resolve(options.getCookie?.()), signal);
      } catch (error) {
        requireCurrentRequest();
        throw error;
      }
      requireCurrentRequest();
      if (cookie) headers.set('Cookie', cookie);
    }

    requireCurrentRequest();
    let response: Response;
    try {
      // Do not race the dispatched transport against abort: a real late access refusal
      // must still reach the caller's current-authorization-visit latch.
      response = await baseFetch(input, {
        ...init,
        headers,
        signal,
        cache: 'no-store',
        credentials: options.usesBrowserCookies ? 'include' : 'omit',
      });
    } catch (error) {
      // Preserve an actual transport cancellation. An unrelated late error does not
      // become a new error in a retired caller.
      if (
        (signal?.aborted || !scopeCurrent()) &&
        !(
          typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          error.name === 'AbortError'
        )
      )
        throw requestAborted();
      throw error;
    }
    const refusal = response.status === 401 || response.status === 403 || response.status === 404;
    if (signal?.aborted || !scopeCurrent()) {
      if (refusal) return retiredRefusal(response);
      throw requestAborted();
    }
    // An already-started recheck is shared with other requests. Cancellation stops
    // only this wait, without erasing the concrete 401 or starting a fresh recheck.
    if (response.status === 401) {
      try {
        await waitForRequest(checkSessionOnce(onUnauthorized, scopeCurrent), signal);
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    }
    return signal?.aborted || !scopeCurrent() ? retiredRefusal(response) : response;
  };

  return authenticatedFetch as typeof fetch;
}
