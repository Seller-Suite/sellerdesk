import type { Hono } from 'hono';
import { ORDER_CONTRACT_V2_MEDIA_TYPE } from '@repo/contracts';

/** Headers a client that understands fulfilment methods sends. */
export const FULFILMENT_CONTRACT_HEADERS = { Accept: ORDER_CONTRACT_V2_MEDIA_TYPE };

/** Wraps an app so every request asks for the fulfilment-method contract unless it names its own Accept, for tests that drive the current shape. */
export function speakingFulfilmentContract<App extends { request: Hono['request'] }>(
  app: App
): App {
  const send = app.request.bind(app);
  app.request = ((input: RequestInfo | URL, init?: RequestInit, ...rest: unknown[]) =>
    (send as (...args: unknown[]) => Response | Promise<Response>)(
      input,
      {
        ...init,
        headers: { ...FULFILMENT_CONTRACT_HEADERS, ...(init?.headers as Record<string, string>) },
      },
      ...rest
    )) as App['request'];
  return app;
}
