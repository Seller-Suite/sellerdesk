import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission, WorkspaceWriteCapabilities } from '@repo/contracts';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  createWorkspaceSelectionProof,
  type WorkspaceSelectionProof,
} from '@/shell/selectionProof';

import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const MEMBER = '8dbbc3a4-939c-4043-874e-15ef064131e0';
const permissions: Permission[] = ['orders.create'];
const capability: WorkspaceWriteCapabilities = {
  workspaceId: WORKSPACE,
  memberId: MEMBER,
  permissions,
  currency: 'INR',
  canCreateOrder: true,
  canCreateProduct: false,
  canAdjustStock: false,
};
type Session = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending?: boolean;
  isRefetching?: boolean;
  error?: Error;
};
const actor = (sessionId = 'session-a'): Session => ({
  data: { user: { id: 'user-a' }, session: { id: sessionId, userId: 'user-a' } },
});
let mockSession: Session;
let mockAtomSession: Session;
let mockScope: {
  selectedWorkspace?: { id: string; permissions: Permission[] };
  isSelectionReady: boolean;
  selectionProof?: WorkspaceSelectionProof;
};
let selection: ReturnType<typeof createWorkspaceSelectionProof>;
let mockAtomAvailable = true;
const mockAtomListeners = new Set<() => void>();
const mockAtom = {
  get: () => mockAtomSession,
  listen: (listener: () => void) => {
    mockAtomListeners.add(listener);
    return () => mockAtomListeners.delete(listener);
  },
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockAtomAvailable ? mockAtom : undefined;
        },
      },
    },
  },
}));
jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: () => mockScope }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function setAtom(value: Session) {
  mockAtomSession = value;
  for (const listener of mockAtomListeners) listener();
}
function connectionPort(initial: number | null) {
  let current = initial;
  const listeners = new Set<() => void>();
  const proof: CapabilityConnectionProof = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    proof,
    set(value: number | null) {
      current = value;
      for (const listener of listeners) listener();
    },
  };
}
function ok() {
  return Response.json(capability);
}

let queryClient: QueryClient;
const props = { enabled: true, visitId: 'same-opening' };
async function setup(
  fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () => ok()),
  connection?: CapabilityConnectionProof,
  getCookie?: () => Promise<string>
) {
  let client = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: getCookie ? { usesBrowserCookies: false, getCookie } : { usesBrowserCookies: true },
  });
  const bindSelection = () =>
    selection.commit(WORKSPACE, permissions.slice().sort().join(','), {
      userId: 'user-a',
      sessionId: 'session-a',
      client,
    });
  if (mockScope.selectionProof) bindSelection();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(useWorkspaceWriteCapabilities, {
    wrapper,
    initialProps: { ...props, connection },
  });
  return {
    ...rendered,
    fetchMock,
    latestProps: { ...props, connection },
    bindSelection,
    replaceClient: () => {
      client = createApiClient('http://api.test', { fetch: fetchMock });
      bindSelection();
    },
  };
}
beforeEach(() => {
  mockSession = actor();
  mockAtomSession = mockSession;
  selection = createWorkspaceSelectionProof();
  selection.commit(WORKSPACE, permissions.slice().sort().join(','));
  mockAtomAvailable = true;
  mockScope = {
    selectedWorkspace: { id: WORKSPACE, permissions },
    isSelectionReady: true,
    selectionProof: selection.proof,
  };
  onlineManager.setOnline(true);
});
afterEach(async () => {
  await act(async () => queryClient.clear());
  mockAtomListeners.clear();
  onlineManager.setOnline(true);
});

it('requires an explicitly supplied connection proof and retires old callbacks on same-tick offline/online ABA', async () => {
  const port = connectionPort(null);
  const { result, fetchMock } = await setup(undefined, port.proof);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.capability).toBeNull();
  await act(async () => port.set(1));
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  const old = result.current.capability;
  const refresh = result.current.refresh;
  const isCurrent = result.current.isCurrent;
  await act(async () => {
    port.set(null);
    expect(isCurrent(old)).toBe(false);
    expect(await refresh()).toBeNull();
    port.set(2);
    expect(await refresh()).toBeNull();
  });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  expect(isCurrent(old)).toBe(false);
});

it('retires immediately at the real auth atom even before React publishes a new session render', async () => {
  const { result, fetchMock } = await setup();
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  const refresh = result.current.refresh;
  const proof = result.current.capability;
  const isCurrent = result.current.isCurrent;
  await act(async () => {
    setAtom(actor('session-b'));
    expect(isCurrent(proof)).toBe(false);
    expect(await refresh()).toBeNull();
    setAtom(actor());
    expect(await refresh()).toBeNull();
  });
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(isCurrent(proof)).toBe(false);
});

it('does not dispatch a retired request after an asynchronous native cookie lookup (requires W52 transport abort guard)', async () => {
  const firstCookie = deferred<string>();
  const getCookie = jest
    .fn<Promise<string>, []>()
    .mockImplementationOnce(() => firstCookie.promise)
    .mockResolvedValue('new-synthetic-cookie');
  const port = connectionPort(1);
  const { result, fetchMock, rerender, latestProps, bindSelection } = await setup(
    undefined,
    port.proof,
    getCookie
  );
  await waitFor(() => expect(getCookie).toHaveBeenCalledTimes(1));
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => port.set(null));
  await act(async () => selection.retire());
  mockScope = { isSelectionReady: false, selectionProof: selection.proof };
  await rerender(latestProps);
  await act(async () => firstCookie.resolve('retired-cookie'));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.capability).toBeNull();
  await act(async () => bindSelection());
  mockScope = {
    selectedWorkspace: { id: WORKSPACE, permissions },
    isSelectionReady: true,
    selectionProof: selection.proof,
  };
  await rerender(latestProps);
  await act(async () => port.set(2));
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Cookie')).toBe(
    'new-synthetic-cookie'
  );
});

it.each([401, 403, 404])(
  'retains a real late %s across null auth and same-auth recovery',
  async (status) => {
    const late = deferred<Response>();
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockImplementationOnce(() => late.promise)
      .mockImplementation(async () => ok());
    const { result, rerender, latestProps } = await setup(fetchMock);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const old = result.current.refresh;
    mockSession = { data: null, isPending: true };
    await act(async () => setAtom(mockSession));
    await rerender(latestProps);
    mockSession = actor();
    await act(async () => setAtom(mockSession));
    await rerender(latestProps);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => late.resolve(new Response(null, { status })));
    await waitFor(() => expect(result.current.error).toMatchObject({ status }));
    expect(result.current.capability).toBeNull();
    expect(await result.current.refresh()).toBeNull();
    expect(await old()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await rerender({ ...latestProps, visitId: 'new-opening' });
    await waitFor(() => expect(result.current.capability).toEqual(capability));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  }
);

it('retained refresh cannot dispatch after selection readiness loss, client replacement or actual unmount', async () => {
  const { result, fetchMock, rerender, latestProps, replaceClient, unmount } = await setup();
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  const first = result.current.refresh;
  mockScope = { ...mockScope, isSelectionReady: false };
  await rerender(latestProps);
  expect(await first()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  mockScope = { ...mockScope, isSelectionReady: true };
  await act(async () => replaceClient());
  await rerender(latestProps);
  await waitFor(() => expect(result.current.capability).toEqual(capability));
  expect(await first()).toBeNull();
  const second = result.current.refresh;
  await unmount();
  expect(await second()).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each(['atom', 'selection'] as const)(
  'an opt-in private proof fails closed without authoritative %s',
  async (missing) => {
    if (missing === 'atom') mockAtomAvailable = false;
    else mockScope = { ...mockScope, selectionProof: undefined };
    const port = connectionPort(1);
    const { result, fetchMock } = await setup(undefined, port.proof);
    expect(result.current.capability).toBeNull();
    expect(await result.current.refresh()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  }
);
