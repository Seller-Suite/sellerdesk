import { ApiClientProvider, createApiClient, type ApiAuthOptions } from '@repo/api-client';
import type { Permission, WorkspaceWriteCapabilities } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

const A = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const B = 'b45abf68-a4bd-466a-b8de-83c62b76d4aa';
const MEMBER = '8dbbc3a4-939c-4043-874e-15ef064131e0';
const OTHER_MEMBER = '9dbbc3a4-939c-4043-874e-15ef064131e0';
const PERMISSIONS: Permission[] = ['orders.create', 'products.write'];
const value: WorkspaceWriteCapabilities = {
  workspaceId: A,
  memberId: MEMBER,
  currency: 'INR',
  permissions: PERMISSIONS,
  canCreateOrder: true,
  canCreateProduct: true,
  canAdjustStock: true,
};
let mockScope: {
  selectedWorkspace?: { id: string; permissions: Permission[] };
  isSelectionReady: boolean;
};
let mockSession: {
  data?: { user: { id: string }; session: { id: string; userId: string } };
  isPending?: boolean;
  isRefetching?: boolean;
  error?: Error;
};
jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: () => mockScope }));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));

function session(id = 'session-a', user = 'user-a') {
  return { data: { user: { id: user }, session: { id, userId: user } } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function response(data: WorkspaceWriteCapabilities = value) {
  return Response.json(data);
}
function refusal(status: number) {
  return Response.json({ error: { code: 'error', message: 'Denied' } }, { status });
}

let queryClient: QueryClient;
const props = { enabled: true, visitId: 'visit-a' };
async function setup(
  fetchMock = jest
    .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
    .mockImplementation(async () => response()),
  initialProps = props,
  auth?: ApiAuthOptions
) {
  let client = createApiClient('http://api.test', { fetch: fetchMock, auth });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 5, staleTime: Infinity, gcTime: Infinity } },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(useWorkspaceWriteCapabilities, { wrapper, initialProps });
  return {
    ...rendered,
    fetchMock,
    replaceQueryClient: (next: QueryClient) => {
      queryClient = next;
    },
    replaceClient: () => {
      client = createApiClient('http://api.test', { fetch: fetchMock, auth });
    },
  };
}
beforeEach(() => {
  mockScope = { isSelectionReady: true, selectedWorkspace: { id: A, permissions: PERMISSIONS } };
  mockSession = session();
});
afterEach(async () => {
  await act(async () => queryClient.clear());
});

it('denies until an actual no-store, abortable scoped read succeeds; explicit refresh invalidates the preceding proof', async () => {
  const first = deferred<Response>();
  const fetchMock = jest.fn().mockImplementationOnce(() => first.promise);
  const { result, unmount } = await setup(fetchMock);
  expect(result.current.canCreateOrder).toBe(false);
  expect(result.current.isPending).toBe(true);
  expect(result.current.isCurrent(null)).toBe(false);
  await act(async () => first.resolve(response()));
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(fetchMock.mock.calls[0][0].toString()).toContain(
    `/api/workspaces/${A}/write-capabilities`
  );
  expect(fetchMock.mock.calls[0][1]).toEqual(
    expect.objectContaining({ cache: 'no-store', signal: expect.anything() })
  );
  const old = result.current.capability;
  const retained = result.current.isCurrent;
  expect(retained(old)).toBe(true);
  const second = deferred<Response>();
  fetchMock.mockImplementationOnce(() => second.promise);
  let refreshing!: Promise<WorkspaceWriteCapabilities | null>;
  await act(async () => {
    refreshing = result.current.refresh();
  });
  expect(retained(old)).toBe(false);
  await waitFor(() => expect(result.current.capability).toBeNull());
  await act(async () => second.resolve(response({ ...value, canCreateOrder: false })));
  const fresh = await refreshing;
  await waitFor(() => expect(result.current.capability).toEqual(fresh));
  expect(result.current.canCreateOrder).toBe(false);
  expect(result.current.canAdjustStock).toBe(true);
  expect(result.current.isCurrent(fresh)).toBe(true);
  expect(retained(old)).toBe(false);
  await unmount();
  expect(retained(fresh)).toBe(false);
});

it.each([401, 403, 404])(
  'latches %s for the visit, clears data, and cannot refresh until a new visit',
  async (status) => {
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(async () => response())
      .mockImplementationOnce(async () => refusal(status));
    const { result, rerender } = await setup(fetchMock);
    await waitFor(() => expect(result.current.canCreateProduct).toBe(true));
    const old = result.current.capability;
    const refresh = result.current.refresh;
    await act(async () => {
      expect(await refresh()).toBeNull();
    });
    await waitFor(() => expect(result.current.error).toMatchObject({ status }));
    expect(result.current.capability).toBeNull();
    expect(result.current.isCurrent(old)).toBe(false);
    await rerender({ ...props, enabled: false });
    await rerender(props);
    await act(async () => {
      expect(await result.current.refresh()).toBeNull();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockImplementationOnce(async () => response());
    await rerender({ ...props, visitId: 'new-visit' });
    await waitFor(() => expect(result.current.canCreateProduct).toBe(true));
    expect(await refresh()).toBeNull();
  }
);

it('rejects mismatched permission fingerprint and keeps that visit refused', async () => {
  const fetchMock = jest
    .fn()
    .mockImplementation(async () =>
      response({ ...value, permissions: ['products.write'], canCreateOrder: false })
    );
  const { result } = await setup(fetchMock);
  await waitFor(() =>
    expect(result.current.error).toMatchObject({ message: 'Workspace capability scope changed.' })
  );
  expect(result.current.canAdjustStock).toBe(false);
  expect(await result.current.refresh()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('binds the actual member id on first success and refuses a change inside a visit', async () => {
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(async () => response())
    .mockImplementationOnce(async () => response({ ...value, memberId: OTHER_MEMBER }));
  const { result } = await setup(fetchMock);
  await waitFor(() => expect(result.current.capability?.memberId).toBe(MEMBER));
  await act(async () => {
    expect(await result.current.refresh()).toBeNull();
  });
  await waitFor(() =>
    expect(result.current.error).toMatchObject({ message: 'Workspace capability scope changed.' })
  );
  expect(result.current.canCreateOrder).toBe(false);
});

it('does not fetch for disabled, missing, mismatched or loading session/scope', async () => {
  const { fetchMock, result, rerender } = await setup(undefined, { ...props, enabled: false });
  expect(result.current.canAdjustStock).toBe(false);
  expect(await result.current.refresh()).toBeNull();
  mockSession = {};
  await rerender(props);
  mockSession = { ...session(), isPending: true };
  await rerender(props);
  mockSession = { ...session(), isRefetching: true };
  await rerender(props);
  mockSession = { ...session(), error: new Error('offline') };
  await rerender(props);
  mockSession = { data: { user: { id: 'other' }, session: { id: 'session-a', userId: 'user-a' } } };
  await rerender(props);
  mockSession = session();
  mockScope = { ...mockScope, isSelectionReady: false };
  await rerender(props);
  mockScope = { isSelectionReady: true };
  await rerender(props);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.capability).toBeNull();
});

it('aborts stale scope reads, including A→B→A, and retained callbacks cannot establish authority', async () => {
  const first = deferred<Response>();
  const second = deferred<Response>();
  const third = deferred<Response>();
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => second.promise)
    .mockImplementationOnce(() => third.promise);
  const { result, rerender } = await setup(fetchMock);
  const old = result.current.refresh;
  mockScope = { isSelectionReady: true, selectedWorkspace: { id: B, permissions: PERMISSIONS } };
  await rerender(props);
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  mockScope = { isSelectionReady: true, selectedWorkspace: { id: A, permissions: PERMISSIONS } };
  await rerender(props);
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => {
    first.resolve(response());
    second.resolve(response({ ...value, workspaceId: B }));
  });
  expect(result.current.capability).toBeNull();
  expect(await old()).toBeNull();
  await act(async () => third.resolve(response({ ...value, canCreateProduct: false })));
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(result.current.canCreateProduct).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('resets on permission, same-user session, user, client and visit changes without cached reuse', async () => {
  const { result, fetchMock, rerender, replaceClient } = await setup();
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  const old = result.current.capability;
  const oldCurrent = result.current.isCurrent;
  mockSession = session('session-b');
  await rerender(props);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(oldCurrent(old)).toBe(false);
  mockSession = session('session-c', 'other-user');
  await rerender(props);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  replaceClient();
  await rerender(props);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  mockScope = {
    isSelectionReady: true,
    selectedWorkspace: { id: A, permissions: ['products.write'] },
  };
  fetchMock.mockImplementationOnce(async () =>
    response({ ...value, permissions: ['products.write'], canCreateOrder: false })
  );
  await rerender(props);
  await waitFor(() => expect(result.current.canAdjustStock).toBe(true));
  expect(result.current.canCreateOrder).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(5);
});

it('fails closed on transient errors without retry, but permits an explicit fresh read', async () => {
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(async () => response())
    .mockImplementationOnce(async () => refusal(503))
    .mockImplementationOnce(async () => response());
  const { result } = await setup(fetchMock);
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  await act(async () => {
    expect(await result.current.refresh()).toBeNull();
  });
  expect(result.current.capability).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => {
    expect(await result.current.refresh()).not.toBeNull();
  });
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('refuses a replaced QueryClient provider until the original client is restored with a fresh read', async () => {
  const { result, fetchMock, rerender, replaceQueryClient } = await setup();
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  const original = queryClient;
  const oldProof = result.current.capability;
  const oldCurrent = result.current.isCurrent;
  const oldRefresh = result.current.refresh;
  const replacement = new QueryClient();
  replaceQueryClient(replacement);
  await rerender(props);
  expect(result.current.capability).toBeNull();
  expect(oldCurrent(oldProof)).toBe(false);
  await act(async () => {
    expect(await oldRefresh()).toBeNull();
    expect(await result.current.refresh()).toBeNull();
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(replacement.getQueryCache().getAll()).toHaveLength(0);
  replaceQueryClient(original);
  await rerender(props);
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(oldCurrent(oldProof)).toBe(false);
  expect(await oldRefresh()).toBeNull();
  await act(async () => replacement.clear());
});

it('latches an already-received 401 before its shared recheck settles when session refetch cancels the caller', async () => {
  const recheck = deferred<void>();
  const onUnauthorized = jest.fn(() => recheck.promise);
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(async () => response())
    .mockImplementationOnce(async () => refusal(401))
    .mockImplementationOnce(async () => response());
  const { result, rerender } = await setup(fetchMock, props, {
    usesBrowserCookies: true,
    onUnauthorized,
  });
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  const oldProof = result.current.capability;
  const oldCurrent = result.current.isCurrent;
  let refreshing!: Promise<WorkspaceWriteCapabilities | null>;
  await act(async () => {
    refreshing = result.current.refresh();
  });
  await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  mockSession = { ...session(), isRefetching: true };
  await rerender(props);
  expect(result.current.capability).toBeNull();
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  // The HTTP refusal is already known. Cancellation of this caller's shared recheck
  // wait preserves its status immediately, without returning the retired response body.
  await waitFor(() =>
    expect(result.current.error).toMatchObject({
      status: 401,
      code: 'unknown_error',
      message: 'Request failed',
    })
  );
  expect(await refreshing).toBeNull();
  mockSession = session();
  await rerender(props);
  expect(result.current.capability).toBeNull();
  expect(oldCurrent(oldProof)).toBe(false);
  expect(await result.current.refresh()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(async () => recheck.resolve());
  expect(result.current.error).toMatchObject({ status: 401 });
  expect(result.current.capability).toBeNull();
  expect(await result.current.refresh()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await rerender({ ...props, visitId: 'new-visit' });
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(onUnauthorized).toHaveBeenCalledTimes(1);
});

it('retains a genuinely late transport 401 after a newer same-visit read starts without rechecking the retired caller', async () => {
  const oldResponse = deferred<Response>();
  const newerResponse = deferred<Response>();
  const onUnauthorized = jest.fn();
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(async () => response())
    .mockImplementationOnce(() => oldResponse.promise)
    .mockImplementationOnce(() => newerResponse.promise)
    .mockImplementationOnce(async () => response());
  const { result, rerender } = await setup(fetchMock, props, {
    usesBrowserCookies: true,
    onUnauthorized,
  });
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  const oldProof = result.current.capability;
  const oldCurrent = result.current.isCurrent;
  let refreshing!: Promise<WorkspaceWriteCapabilities | null>;
  await act(async () => {
    refreshing = result.current.refresh();
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  mockSession = { ...session(), isRefetching: true };
  await rerender(props);
  expect(result.current.capability).toBeNull();
  expect(fetchMock.mock.calls[1][1].signal.aborted).toBe(true);
  mockSession = session();
  await rerender(props);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(result.current.capability).toBeNull();
  expect(oldCurrent(oldProof)).toBe(false);
  // The synthetic underlying transport ignores abort and returns an actual refusal later.
  await act(async () =>
    oldResponse.resolve(
      Response.json(
        { error: { code: 'denied', message: 'TEST-ONLY retired private failure' } },
        { status: 401 }
      )
    )
  );
  await waitFor(() =>
    expect(result.current.error).toMatchObject({
      status: 401,
      code: 'unknown_error',
      message: 'Request failed',
    })
  );
  expect(onUnauthorized).not.toHaveBeenCalled();
  expect(await refreshing).toBeNull();
  await act(async () => newerResponse.resolve(response()));
  expect(result.current.capability).toBeNull();
  expect(result.current.canCreateOrder).toBe(false);
  expect(result.current.canCreateProduct).toBe(false);
  expect(result.current.canAdjustStock).toBe(false);
  expect(await result.current.refresh()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  await rerender({ ...props, visitId: 'new-visit' });
  await waitFor(() => expect(result.current.canCreateOrder).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(onUnauthorized).not.toHaveBeenCalled();
});

it('fresh proof invalidates the old currency and rejects unsupported monetary availability', async () => {
  const fetchMock = jest
    .fn()
    .mockImplementationOnce(async () => response())
    .mockImplementationOnce(async () =>
      response({ ...value, currency: 'USD', canCreateOrder: false, canCreateProduct: false })
    );
  const { result } = await setup(fetchMock);
  await waitFor(() => expect(result.current.capability?.currency).toBe('INR'));
  const old = result.current.capability;
  await act(async () => {
    const fresh = await result.current.refresh();
    expect(fresh?.currency).toBe('USD');
    expect(fresh?.canCreateOrder).toBe(false);
    expect(fresh?.canAdjustStock).toBe(true);
    expect(result.current.isCurrent(old)).toBe(false);
    expect(result.current.isCurrent(fresh)).toBe(true);
  });
  await waitFor(() => expect(result.current.capability?.currency).toBe('USD'));
});
