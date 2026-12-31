const HEALTH_TIMEOUT_MS = 5_000;
type HealthFetch = typeof fetch;

export type HealthProbeOptions = {
  /** Explicitly permitted only for development loopback; never fall back from HTTPS. */
  allowLoopbackHttp?: boolean;
  fetcher?: HealthFetch;
};

/** Only the already configured API origin is eligible; an unsafe/malformed URL never triggers a request. */
export function resolveHealthUrl(apiUrl: string, allowLoopbackHttp = false): string | null {
  try {
    const base = new URL(apiUrl);
    if (
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      base.pathname !== '/' ||
      (base.protocol !== 'https:' &&
        !(
          allowLoopbackHttp &&
          base.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
        ))
    )
      return null;
    return new URL('/health', base.origin).href;
  } catch {
    return null;
  }
}

/** Fresh service proof: no auth/cookies/identifiers, no cache/redirect, bounded timeout and retirement. */
export function createServiceHealthProbe(apiUrl: string, options: HealthProbeOptions = {}) {
  const url = resolveHealthUrl(apiUrl, options.allowLoopbackHttp);
  const fetcher = options.fetcher ?? globalThis.fetch;
  return async (retirement: AbortSignal): Promise<boolean> => {
    if (!url || retirement.aborted) return false;
    const controller = new AbortController();
    let retire: () => void = () => undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stop = new Promise<false>((resolve) => {
      retire = () => {
        controller.abort();
        resolve(false);
      };
      retirement.addEventListener('abort', retire, { once: true });
      timeout = setTimeout(retire, HEALTH_TIMEOUT_MS);
    });
    const check = async () => {
      try {
        const response = await fetcher(url, {
          method: 'GET',
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (
          controller.signal.aborted ||
          response.status !== 200 ||
          response.redirected ||
          response.url !== url
        )
          return false;
        if (!response.headers.get('content-type')?.toLowerCase().includes('application/json'))
          return false;
        const body: unknown = await response.json();
        return (
          !controller.signal.aborted &&
          typeof body === 'object' &&
          body !== null &&
          Object.keys(body).length === 1 &&
          'status' in body &&
          body.status === 'ok'
        );
      } catch {
        return false;
      }
    };
    try {
      return await Promise.race([check(), stop]);
    } finally {
      retirement.removeEventListener('abort', retire);
      if (timeout !== undefined) clearTimeout(timeout);
    }
  };
}
