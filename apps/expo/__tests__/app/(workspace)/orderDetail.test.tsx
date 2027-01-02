import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { OrderDetailScreen } from '@repo/orders';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReactNode, PropsWithChildren, ComponentType } from 'react';
import { AppState } from 'react-native';
import type { Permission } from '@repo/contracts';
import { createOrderDirectoryAuthorityFixture } from '../../utils/orderDirectoryAuthorityFixture';
import { capabilityFor } from '../../utils/ordersRouteHarness';

import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

// The screen is replaced by a spy so the route is tested on what it passes in, not on the order screen itself.
jest.mock('@repo/orders', () => ({
  ...jest.requireActual('@repo/orders'),
  OrderDetailScreen: jest.fn(() => null),
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('../../utils/customerRouterMock').expoRouterModule,
  router: { back: jest.fn(), canGoBack: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));

jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: jest.fn() }));
const readMockWorkspace = jest.mocked(useWorkspaceContext);

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(),
    $store: {
      atoms: {
        get session() {
          return mockAuthority.atom;
        },
      },
    },
  },
}));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));
let mockAuthority: ReturnType<typeof createOrderDirectoryAuthorityFixture>;
let Root: ComponentType<PropsWithChildren>;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
afterEach(() => {
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});
function resetAuthority() {
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  mockAuthority = createOrderDirectoryAuthorityFixture(
    () => authClient.useSession(),
    () => readMockWorkspace().selectedWorkspace ?? null,
    () => apiClient
  );
  Root = mockAuthority.wrap(({ children }: PropsWithChildren) => <>{children}</>);
}
function settled() {
  const s = authClient.useSession();
  const w = readMockWorkspace();
  return Boolean(
    s.data?.user.id &&
    s.data.session.id &&
    s.data.user.id === s.data.session.userId &&
    !s.isPending &&
    !s.isRefetching &&
    !s.error &&
    w.isSelectionReady &&
    w.selectedWorkspace?.permissions.includes('orders.read')
  );
}
async function awaitAdmission() {
  if (settled())
    await waitFor(() =>
      expect(lastScreenProps()?.workspace).toMatchObject({
        workspaceId: readMockWorkspace().selectedWorkspace!.id,
        userId: authClient.useSession().data!.user.id,
      })
    );
}

const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
const USER_ID = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
const SESSION_ID = '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f';
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const PERMISSIONS = ['orders.read', 'orders.create'] as const;

type SessionResult = ReturnType<typeof authClient.useSession>;

/** A synthetic settled session whose two records name the same user. */
function sessionResult(overrides: Partial<SessionResult> = {}): SessionResult {
  return {
    data: { user: { id: USER_ID }, session: { id: SESSION_ID, userId: USER_ID } },
    isPending: false,
    isRefetching: false,
    error: null,
    ...overrides,
  } as unknown as SessionResult;
}

/** Selects the synthetic workspace, ready unless a test says otherwise. */
function selectWorkspace(
  overrides: { permissions?: string[]; isSelectionReady?: boolean; none?: boolean } = {}
) {
  jest.mocked(useWorkspaceContext).mockReturnValue({
    workspaces: [],
    selectionProof: mockAuthority.selection,
    selectedWorkspace: overrides.none
      ? undefined
      : {
          id: WORKSPACE_ID,
          name: 'TEST-ONLY Workspace',
          permissions: overrides.permissions ?? [...PERMISSIONS],
        },
    isSelectionReady: overrides.isSelectionReady ?? true,
    selectWorkspace: jest.fn(),
  } as unknown as ReturnType<typeof useWorkspaceContext>);
}

const fetchStub = jest.fn(async () =>
  Response.json(
    capabilityFor({
      workspaceId: WORKSPACE_ID,
      permissions: readMockWorkspace().selectedWorkspace?.permissions as Permission[],
    })
  )
);
let apiClient = createApiClient('http://api.test', { fetch: fetchStub });

/** Renders the route inside a query cache and transport the test can inspect and replace. */
function Providers({ queryClient, children }: { queryClient: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={apiClient}>
        <Root>{children}</Root>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

/** Renders the route and returns a rerender that keeps the same cache. */
async function renderRoute(queryClient = new QueryClient()) {
  const view = await render(
    <Providers queryClient={queryClient}>
      <OrderDetailRoute />
    </Providers>
  );
  await awaitAdmission();
  return {
    queryClient,
    view,
    rerender: async () => {
      await act(async () => {
        mockAuthority.notify();
        await view.rerender(
          <Providers queryClient={queryClient}>
            <OrderDetailRoute />
          </Providers>
        );
      });
      await awaitAdmission();
    },
  };
}

/** The props the route last handed to the order detail screen. */
function lastScreenProps() {
  const calls = jest.mocked(OrderDetailScreen).mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe('OrderDetailRoute', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    apiClient = createApiClient('http://api.test', { fetch: fetchStub });
    jest.mocked(useLocalSearchParams).mockReturnValue({ orderId: ORDER_ID });
    jest.mocked(authClient.useSession).mockReturnValue(sessionResult());
    resetAuthority();
    selectWorkspace();
  });

  it('passes the order id from the URL, the signed-in user and the selected workspace with its permissions', async () => {
    await renderRoute();

    expect(lastScreenProps()).toMatchObject({
      orderId: ORDER_ID,
      workspace: { userId: USER_ID, workspaceId: WORKSPACE_ID, permissions: [...PERMISSIONS] },
    });
  });

  it('reads nothing while there is no signed-in user', async () => {
    jest.mocked(authClient.useSession).mockReturnValue(sessionResult({ data: null }));

    await renderRoute();

    expect(OrderDetailScreen).not.toHaveBeenCalled();
  });

  it('refetches the workspaces list when the screen reports lost access, so permissions catch up', async () => {
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    await renderRoute(queryClient);

    lastScreenProps()?.onAccessLost?.();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY });
  });

  it('reads nothing while no workspace is selected', async () => {
    selectWorkspace({ none: true, isSelectionReady: false });

    await renderRoute();

    expect(OrderDetailScreen).not.toHaveBeenCalled();
  });

  it('goes back when the order was opened from another screen', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(true);
    await renderRoute();

    await act(async () => {
      lastScreenProps()?.onBack?.();
    });

    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('replaces with the inbox when there is no history to return to', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(false);
    await renderRoute();

    await act(async () => {
      lastScreenProps()?.onBack?.();
    });

    expect(router.replace).toHaveBeenCalledWith('/inbox');
    expect(router.back).not.toHaveBeenCalled();
  });
});

describe('OrderDetailRoute readiness and scope', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    apiClient = createApiClient('http://api.test', { fetch: fetchStub });
    jest.mocked(useLocalSearchParams).mockReturnValue({ orderId: ORDER_ID });
    jest.mocked(router.canGoBack).mockReturnValue(true);
    jest.mocked(authClient.useSession).mockReturnValue(sessionResult());
    resetAuthority();
    selectWorkspace();
  });

  const NOT_READY: [string, () => void][] = [
    [
      'a pending session',
      () => jest.mocked(authClient.useSession).mockReturnValue(sessionResult({ isPending: true })),
    ],
    [
      'a session being refetched',
      () =>
        jest.mocked(authClient.useSession).mockReturnValue(sessionResult({ isRefetching: true })),
    ],
    [
      'an errored session',
      () =>
        jest.mocked(authClient.useSession).mockReturnValue(
          sessionResult({
            error: {
              status: 500,
              statusText: 'x',
              error: 'x',
            } as unknown as SessionResult['error'],
          })
        ),
    ],
    [
      'a session record naming another user',
      () =>
        jest.mocked(authClient.useSession).mockReturnValue(
          sessionResult({
            data: { user: { id: USER_ID }, session: { id: SESSION_ID, userId: 'other' } },
          } as unknown as Partial<SessionResult>)
        ),
    ],
    ['a workspace selection that is not ready', () => selectWorkspace({ isSelectionReady: false })],
  ];

  it.each(NOT_READY)('mounts no detail for %s', async (_label, makeNotReady) => {
    makeNotReady();

    await renderRoute();

    expect(OrderDetailScreen).not.toHaveBeenCalled();
  });

  it('removes the detail during revalidation, ignores its retained handlers, then mounts a fresh one', async () => {
    const { queryClient, rerender } = await renderRoute();
    const retained = lastScreenProps();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    queryClient.setQueryData(['orders', 'detail', WORKSPACE_ID, USER_ID, 'k', ORDER_ID], { x: 1 });
    queryClient.setQueryData(['orders', 'payment-history', WORKSPACE_ID, USER_ID, 'k', ORDER_ID], {
      x: 1,
    });
    const mountsBefore = jest.mocked(OrderDetailScreen).mock.calls.length;

    jest.mocked(authClient.useSession).mockReturnValue(sessionResult({ isRefetching: true }));
    await rerender();

    expect(jest.mocked(OrderDetailScreen).mock.calls.length).toBe(mountsBefore);
    expect(queryClient.getQueriesData({ queryKey: ['orders'] })).toHaveLength(0);
    await act(async () => {
      retained?.onBack?.();
      retained?.onAccessLost?.();
    });
    expect(router.back).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();

    jest.mocked(authClient.useSession).mockReturnValue(sessionResult());
    await rerender();
    await waitFor(() =>
      expect(jest.mocked(OrderDetailScreen).mock.calls.length).toBeGreaterThan(mountsBefore)
    );
  });

  it('ignores a handler retained from an instance retired by a session change', async () => {
    const { queryClient, rerender } = await renderRoute();
    const retained = lastScreenProps();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

    jest.mocked(authClient.useSession).mockReturnValue(
      sessionResult({
        data: { user: { id: USER_ID }, session: { id: 'new-session', userId: USER_ID } },
      } as unknown as Partial<SessionResult>)
    );
    await rerender();
    await act(async () => {
      retained?.onBack?.();
      retained?.onAccessLost?.();
    });

    expect(router.back).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    await waitFor(() => expect(lastScreenProps()?.onBack).not.toBe(retained?.onBack));
  });

  it.each([
    ['a permission change', () => selectWorkspace({ permissions: ['orders.read'] })],
    [
      'a replaced API client',
      () => {
        apiClient = createApiClient('http://api.test', { fetch: fetchStub });
      },
    ],
  ])('retires the old instance on %s', async (_label, change) => {
    const { rerender } = await renderRoute();
    const retained = lastScreenProps();

    change();
    await rerender();
    await act(async () => retained?.onBack?.());

    expect(router.back).not.toHaveBeenCalled();
    await waitFor(() => expect(lastScreenProps()?.onBack).not.toBe(retained?.onBack));
  });

  it('ignores a retained back handler after the route unmounts', async () => {
    const { view } = await renderRoute();
    const retained = lastScreenProps();

    await view.unmount();
    await act(async () => retained?.onBack?.());

    expect(router.back).not.toHaveBeenCalled();
  });
});
