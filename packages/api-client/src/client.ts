import type { AppType } from '@repo/api';
import { hc } from 'hono/client';

export type ApiClient = ReturnType<typeof hc<AppType>>;

export type ApiClientOptions = {
  fetch?: typeof fetch;
};

export function createApiClient(baseUrl: string, options: ApiClientOptions = {}): ApiClient {
  return hc<AppType>(baseUrl, options.fetch ? { fetch: options.fetch } : undefined);
}
