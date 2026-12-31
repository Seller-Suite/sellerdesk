import { ApiError, createApiClient, listWorkspaces } from '@repo/api-client';
import { listWorkspacesResponseSchema } from '@repo/contracts';
import { QueryClient } from '@tanstack/react-query';

import { MAX_QUERY_RETRIES } from '@/providers/constants';
import {
  clearQueriesForOtherWorkspaces,
  isScopedToOtherWorkspace,
  shouldRetryQuery,
} from '@/providers/utils';

// A real schema failure: the workspace list parser rejects a body without the workspaces array.
const schemaParseError = listWorkspacesResponseSchema.safeParse({}).error as Error;

describe('isScopedToOtherWorkspace', () => {
  it('flags only workspace-scoped keys whose workspace id differs', () => {
    expect(isScopedToOtherWorkspace(['inbox', 'counts', 'ws-1'], 'ws-2')).toBe(true);
    expect(isScopedToOtherWorkspace(['inbox', 'counts', 'ws-2'], 'ws-2')).toBe(false);
  });

  it('keeps keys that carry no workspace id', () => {
    expect(isScopedToOtherWorkspace(['workspaces', 'user-1'], 'ws-2')).toBe(false);
    expect(isScopedToOtherWorkspace(['auth', 'socialProviders'], 'ws-2')).toBe(false);
  });

  it('flags order detail keys of another workspace, which carry the workspace id at index 2', () => {
    expect(isScopedToOtherWorkspace(['orders', 'detail', 'ws-1', 'order-1'], 'ws-2')).toBe(true);
    expect(isScopedToOtherWorkspace(['orders', 'detail', 'ws-2', 'order-1'], 'ws-2')).toBe(false);
  });

  it('flags every workspace-scoped key when no business is selected', () => {
    expect(isScopedToOtherWorkspace(['inbox', 'counts', 'ws-1'], undefined)).toBe(true);
    expect(isScopedToOtherWorkspace(['workspaces', 'user-1'], undefined)).toBe(false);
  });

  it('keeps admin keys, whose index 2 is an admin id and not a workspace id', () => {
    expect(isScopedToOtherWorkspace(['admin', 'users', 'admin-1', 1], 'ws-2')).toBe(false);
  });
});

describe('clearQueriesForOtherWorkspaces', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
  });

  afterEach(() => {
    // Release GC timers for the retained test queries after each assertion.
    queryClient.clear();
  });

  it('removes queries of other workspaces and keeps the rest', () => {
    queryClient.setQueryData(['inbox', 'counts', 'ws-1'], 1);
    queryClient.setQueryData(['inbox', 'counts', 'ws-2'], 2);
    queryClient.setQueryData(['workspaces', 'user-1'], []);

    clearQueriesForOtherWorkspaces(queryClient, 'ws-2');

    expect(queryClient.getQueryData(['inbox', 'counts', 'ws-1'])).toBeUndefined();
    expect(queryClient.getQueryData(['inbox', 'counts', 'ws-2'])).toBe(2);
    expect(queryClient.getQueryData(['workspaces', 'user-1'])).toEqual([]);
  });

  it('removes every workspace-scoped query when no business is selected, and still keeps unscoped ones', () => {
    queryClient.setQueryData(['inbox', 'counts', 'ws-1'], 1);
    queryClient.setQueryData(['orders', 'detail', 'ws-2', 'order-1'], 2);
    queryClient.setQueryData(['workspaces', 'user-1'], []);

    clearQueriesForOtherWorkspaces(queryClient, undefined);

    expect(queryClient.getQueryData(['inbox', 'counts', 'ws-1'])).toBeUndefined();
    expect(queryClient.getQueryData(['orders', 'detail', 'ws-2', 'order-1'])).toBeUndefined();
    expect(queryClient.getQueryData(['workspaces', 'user-1'])).toEqual([]);
  });

  it('keeps admin user pages when a business is selected', () => {
    queryClient.setQueryData(['admin', 'users', 'admin-1', 1], ['page-1']);

    clearQueriesForOtherWorkspaces(queryClient, 'ws-2');

    expect(queryClient.getQueryData(['admin', 'users', 'admin-1', 1])).toEqual(['page-1']);
  });
});

describe('shouldRetryQuery', () => {
  const apiError = (status: number) => new ApiError(status, 'x', 'x');

  it('retries a network failure, which fetch reports as a TypeError', () => {
    expect(shouldRetryQuery(0, new TypeError('Network request failed'))).toBe(true);
    expect(shouldRetryQuery(0, new TypeError('Failed to fetch'))).toBe(true);
  });

  it('retries 5xx and 429 API errors', () => {
    expect(shouldRetryQuery(0, apiError(503))).toBe(true);
    expect(shouldRetryQuery(1, apiError(500))).toBe(true);
    expect(shouldRetryQuery(0, apiError(429))).toBe(true);
  });

  it('does not retry other 4xx API errors', () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(shouldRetryQuery(0, apiError(status))).toBe(false);
    }
  });

  it('does not retry a response that fails to parse, whether it is JSON or the schema', () => {
    expect(shouldRetryQuery(0, new SyntaxError('Unexpected token < in JSON'))).toBe(false);
    expect(shouldRetryQuery(0, schemaParseError)).toBe(false);
  });

  it('still receives a network failure from the real client as a TypeError, so the policy retries it', async () => {
    // Goes through the authenticated fetch wrapper the app uses, to confirm the wrapper does not re-wrap the rejection.
    const client = createApiClient('http://api.test', {
      auth: { usesBrowserCookies: true },
      fetch: jest.fn(async () => {
        throw new TypeError('Network request failed');
      }),
    });

    const failure = await listWorkspaces(client).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(TypeError);
    expect(shouldRetryQuery(0, failure)).toBe(true);
  });

  it('stops at the bounded retry count', () => {
    expect(shouldRetryQuery(MAX_QUERY_RETRIES - 1, new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldRetryQuery(MAX_QUERY_RETRIES, new TypeError('Failed to fetch'))).toBe(false);
    expect(shouldRetryQuery(MAX_QUERY_RETRIES, apiError(503))).toBe(false);
  });
});
