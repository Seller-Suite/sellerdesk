import { OrderDetailHost } from '@/orders/orderDetailHost';
import { ORDER_DETAIL_HOST_STRINGS } from '@/orders/orderDetailHost/constants';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { ApiClientProvider, type ApiClient } from '@repo/api-client';
import { OrderDetailScreen } from '@repo/orders';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';

const mockLifecycle = { mount: jest.fn(), unmount: jest.fn() };

// The screen is replaced by a spy that records mounts, so the host is tested on what it passes in and when it mounts.
jest.mock('@repo/orders', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    OrderDetailScreen: jest.fn(() => {
      useEffect(() => {
        mockLifecycle.mount();
        return () => mockLifecycle.unmount();
      }, []);
      return null;
    }),
  };
});

jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: jest.fn() }));

jest.mock('@/lib/authClient', () => ({ authClient: { useSession: jest.fn() } }));

const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
const USER_ID = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
const OTHER_USER_ID = '9c8d7e6f-5a4b-4c3d-8e2f-1a0b9c8d7e6f';
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const SESSION_ID = 'session-one';
const PERMISSIONS = ['orders.read', 'orders.create'] as const;

type SessionState = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
};
type SelectionState = {
  selectedWorkspace: { id: string; name: string; permissions: string[] } | undefined;
  isSelectionReady: boolean;
};

const readySession = (overrides: Partial<SessionState> = {}): SessionState => ({
  data: { user: { id: USER_ID }, session: { id: SESSION_ID, userId: USER_ID } },
  isPending: false,
  isRefetching: false,
  error: null,
  ...overrides,
});
const readySelection = (overrides: Partial<SelectionState> = {}): SelectionState => ({
  selectedWorkspace: {
    id: WORKSPACE_ID,
    name: 'TEST-ONLY Workspace',
    permissions: [...PERMISSIONS],
  },
  isSelectionReady: true,
  ...overrides,
});

/** Sets what the mocked session and workspace selection report on the next render. */
function setState(session: SessionState, selection: SelectionState) {
  jest
    .mocked(authClient.useSession)
    .mockReturnValue(session as unknown as ReturnType<typeof authClient.useSession>);
  jest.mocked(useWorkspaceContext).mockReturnValue({
    workspaces: [],
    selectWorkspace: jest.fn(),
    ...selection,
  } as unknown as ReturnType<typeof useWorkspaceContext>);
}

const CLIENT = {} as ApiClient;
const queryClient = new QueryClient();

/** The host inside the query and API client providers, over the given client. */
function tree(client: ApiClient = CLIENT, client2 = queryClient) {
  return (
    <QueryClientProvider client={client2}>
      <ApiClientProvider client={client}>
        <OrderDetailHost onBack={jest.fn()} orderId={ORDER_ID} />
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

/** The props the host last handed to the order detail screen. */
function lastScreenProps() {
  const calls = jest.mocked(OrderDetailScreen).mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe('OrderDetailHost', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setState(readySession(), readySelection());
  });

  it('mounts the screen with the order, the user, the workspace and its permissions once everything agrees', async () => {
    await render(tree());

    expect(lastScreenProps()).toMatchObject({
      orderId: ORDER_ID,
      returnStockEnabled: false,
      workspace: { userId: USER_ID, workspaceId: WORKSPACE_ID, permissions: [...PERMISSIONS] },
    });
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the session is still loading', readySession({ isPending: true }), readySelection()],
    ['the session is refetching', readySession({ isRefetching: true }), readySelection()],
    ['the session failed', readySession({ error: new Error('boom') }), readySelection()],
    ['there is no session', readySession({ data: null }), readySelection()],
    [
      'the session has no id',
      readySession({ data: { user: { id: USER_ID }, session: { id: '', userId: USER_ID } } }),
      readySelection(),
    ],
    [
      'the session belongs to another user',
      readySession({
        data: { user: { id: USER_ID }, session: { id: SESSION_ID, userId: OTHER_USER_ID } },
      }),
      readySelection(),
    ],
    ['the selection is not ready', readySession(), readySelection({ isSelectionReady: false })],
    ['no workspace is selected', readySession(), readySelection({ selectedWorkspace: undefined })],
  ])('reads nothing while %s', async (_name, session, selection) => {
    setState(session, selection);

    await render(tree());

    expect(OrderDetailScreen).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-detail-host-waiting')).toHaveTextContent(
      ORDER_DETAIL_HOST_STRINGS.waiting
    );
  });

  it('says so and reads nothing for a member without orders.read', async () => {
    setState(
      readySession(),
      readySelection({
        selectedWorkspace: { id: WORKSPACE_ID, name: 'W', permissions: ['orders.create'] },
      })
    );

    await render(tree());

    expect(OrderDetailScreen).not.toHaveBeenCalled();
    expect(screen.getByTestId('order-detail-host-denied')).toHaveTextContent(
      ORDER_DETAIL_HOST_STRINGS.denied
    );
  });

  it('mounts once when a deferred session settles, and not before', async () => {
    setState(readySession({ isPending: true, data: null }), readySelection());
    const { rerender } = await render(tree());
    expect(mockLifecycle.mount).not.toHaveBeenCalled();

    setState(readySession(), readySelection());
    await rerender(tree());

    expect(mockLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(mockLifecycle.unmount).not.toHaveBeenCalled();
  });

  it('retires the screen as soon as the session refetches or reports an error, and again mounts a fresh one after', async () => {
    const { rerender } = await render(tree());
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(1);

    setState(readySession({ isRefetching: true }), readySelection());
    await rerender(tree());
    expect(mockLifecycle.unmount).toHaveBeenCalledTimes(1);

    setState(readySession(), readySelection());
    await rerender(tree());
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(2);
  });

  it('remounts for another session of the same user, another workspace, another role and another client', async () => {
    const { rerender } = await render(tree());
    let mounts = mockLifecycle.mount.mock.calls.length;

    setState(
      readySession({
        data: { user: { id: USER_ID }, session: { id: 'session-two', userId: USER_ID } },
      }),
      readySelection()
    );
    await rerender(tree());
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(++mounts);

    setState(
      readySession({
        data: { user: { id: USER_ID }, session: { id: 'session-two', userId: USER_ID } },
      }),
      readySelection({
        selectedWorkspace: { id: 'other-workspace', name: 'W', permissions: [...PERMISSIONS] },
      })
    );
    await rerender(tree());
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(++mounts);

    setState(
      readySession({
        data: { user: { id: USER_ID }, session: { id: 'session-two', userId: USER_ID } },
      }),
      readySelection({
        selectedWorkspace: { id: 'other-workspace', name: 'W', permissions: ['orders.read'] },
      })
    );
    await rerender(tree());
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(++mounts);

    await rerender(tree({} as ApiClient));
    expect(mockLifecycle.mount).toHaveBeenCalledTimes(++mounts);
    expect(mockLifecycle.unmount).toHaveBeenCalledTimes(mounts - 1);
  });

  it('keeps the same screen when only the order of the permissions changes', async () => {
    const { rerender } = await render(tree());

    setState(
      readySession(),
      readySelection({
        selectedWorkspace: {
          id: WORKSPACE_ID,
          name: 'TEST-ONLY Workspace',
          permissions: [...PERMISSIONS].reverse(),
        },
      })
    );
    await rerender(tree());

    expect(mockLifecycle.mount).toHaveBeenCalledTimes(1);
    expect(mockLifecycle.unmount).not.toHaveBeenCalled();
  });

  it('refetches the workspaces list when the screen reports lost access, so permissions catch up', async () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(tree(CLIENT, client));

    lastScreenProps()?.onAccessLost?.();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY });
  });
});
