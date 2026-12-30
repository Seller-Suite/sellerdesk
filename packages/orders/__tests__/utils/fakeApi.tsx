import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_HEADER } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';

/** The base URL the fake client uses; requests are recorded by path, so the host never matters. */
export const TEST_API_BASE_URL = 'http://api.test';

/** One request the fake client received: its method, path, parsed JSON body and idempotency key. */
export type FakeRequest = {
  method: string;
  path: string;
  search: string;
  body: unknown;
  idempotencyKey: string | null;
};

/** Answers one request; tests return the response the server would send for it. */
export type FakeResponder = (request: FakeRequest) => Response | Promise<Response>;

/** A fake API: the typed client, the recorded requests and the responder behind them. */
export type FakeApi = {
  client: ApiClient;
  requests: FakeRequest[];
};

/** Builds the typed client over a fetch that records each request and answers it with the responder. */
export function createFakeApi(respond: FakeResponder): FakeApi {
  const requests: FakeRequest[] = [];
  const fetchImplementation = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const request: FakeRequest = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      search: url.search,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      idempotencyKey: headers.get(IDEMPOTENCY_KEY_HEADER),
    };
    requests.push(request);
    return respond(request);
  };
  return {
    client: createApiClient(TEST_API_BASE_URL, { fetch: fetchImplementation }),
    requests,
  };
}

/** A JSON response with the given status, shaped like the API's success body. */
export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

/** A failed response in the API's error envelope, with optional per-field messages. */
export function errorResponse(
  status: number,
  code: string,
  message = 'Refused.',
  fields?: Record<string, string>
): Response {
  return Response.json({ error: { code, message, ...(fields ? { fields } : {}) } }, { status });
}

/** A query client that never retries and keeps nothing between tests, so each test starts clean. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
}

/** Renders a component inside the query and API providers the screens expect. */
export async function renderWithApi(
  ui: ReactElement,
  api: FakeApi,
  queryClient: QueryClient = createTestQueryClient()
) {
  const wrapped = (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={api.client}>{ui}</ApiClientProvider>
    </QueryClientProvider>
  );
  const result = await render(wrapped);
  return { ...result, queryClient };
}

/** A wrapper for hooks that need the query and API providers, built over the given fake API. */
export function createApiWrapper(api: FakeApi, queryClient: QueryClient = createTestQueryClient()) {
  /** Supplies the providers around a hook under test. */
  return function ApiWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={api.client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
  };
}
