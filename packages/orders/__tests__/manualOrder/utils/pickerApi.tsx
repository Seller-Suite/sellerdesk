import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import type { CustomerPickerItem } from '../../../src/manualOrder/types';
import type { OrderWorkspaceScope } from '../../../src/types';
import type { ReactNode } from 'react';

export const PICKER_USER_ID = 'user-1';
export const PICKER_WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
export const OTHER_WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';

/** The three permissions the lookup needs, so a test can drop one at a time. */
export const PICKER_PERMISSIONS = ['orders.read', 'orders.create', 'inbox.read'] as const;

/** A scope that may use the picker, with any part replaced for a test. */
export function buildPickerScope(
  overrides: Partial<OrderWorkspaceScope> = {}
): OrderWorkspaceScope {
  return {
    userId: PICKER_USER_ID,
    workspaceId: PICKER_WORKSPACE_ID,
    permissions: PICKER_PERMISSIONS,
    ...overrides,
  };
}

/** Two masked customers, the only shape the API returns. */
export const ASHA: CustomerPickerItem = {
  customerId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Asha Rao',
  phoneLast4: '4321',
};
export const ROHAN: CustomerPickerItem = {
  customerId: '44444444-4444-4444-8444-444444444444',
  displayName: 'Rohan Das',
  phoneLast4: null,
};

/** One search request the fake fetch received and has not answered yet. */
export type PendingSearch = {
  path: string;
  url: string;
  method: string;
  cache: RequestCache | undefined;
  body: unknown;
  signal: AbortSignal | undefined;
  /** Answers the request as the server would. */
  respond: (response: Response) => void;
  /** Fails the request in transit, as a lost connection does. */
  fail: (error: unknown) => void;
};

/** A fake API whose answers the test releases by hand, so ordering and cancellation can be checked. */
export type PickerApi = {
  client: ApiClient;
  requests: PendingSearch[];
};

/**
 * Builds the typed client over a fetch that holds every request until the test answers it. By default an abort
 * rejects the request as real fetch does; with ignoreAbort the answer still arrives, to prove late answers are dropped.
 */
export function createPickerApi({
  ignoreAbort = false,
}: { ignoreAbort?: boolean } = {}): PickerApi {
  const requests: PendingSearch[] = [];
  const fetchImplementation = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(String(input));
      requests.push({
        path: url.pathname,
        url: url.toString(),
        method: init?.method ?? 'GET',
        cache: init?.cache,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        signal: init?.signal ?? undefined,
        respond: resolve,
        fail: reject,
      });
      if (!ignoreAbort) {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
        );
      }
    });
  return { client: createApiClient('http://api.test', { fetch: fetchImplementation }), requests };
}

/** The request the fake fetch received at this position; fails the test if there is none. */
export function requestAt(api: PickerApi, index: number): PendingSearch {
  const request = api.requests[index];
  if (!request) throw new Error(`No request was sent at position ${index}.`);
  return request;
}

/** A success body for the search endpoint. */
export function searchResponse(items: readonly CustomerPickerItem[], hasMore = false): Response {
  return Response.json({ items, hasMore });
}

/** A failed response in the API's error envelope. */
export function searchError(status: number, code: string): Response {
  return Response.json(
    { error: { code, message: 'Server text that must never be shown.' } },
    { status }
  );
}

/** Supplies the API client the picker reads. */
export function createPickerWrapper(api: PickerApi) {
  /** Wraps a hook or component in the API provider. */
  return function PickerWrapper({ children }: { children: ReactNode }) {
    return <ApiClientProvider client={api.client}>{children}</ApiClientProvider>;
  };
}
