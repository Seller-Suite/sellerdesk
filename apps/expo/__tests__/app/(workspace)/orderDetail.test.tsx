import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { OrderDetailScreen } from '@repo/orders';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';

// The screen is replaced by a spy so the route is tested on what it passes in, not on the order screen itself.
jest.mock('@repo/orders', () => ({ OrderDetailScreen: jest.fn(() => null) }));

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));

jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: jest.fn() }));

jest.mock('@/lib/authClient', () => ({ authClient: { useSession: jest.fn() } }));

const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
const USER_ID = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const PERMISSIONS = ['orders.read', 'orders.create'] as const;

/** Renders the route inside a query client the test can inspect. */
async function renderRoute(queryClient = new QueryClient()) {
  await render(
    <QueryClientProvider client={queryClient}>
      <OrderDetailRoute />
    </QueryClientProvider>
  );
  return queryClient;
}

/** The props the route last handed to the order detail screen. */
function lastScreenProps() {
  const calls = jest.mocked(OrderDetailScreen).mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe('OrderDetailRoute', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useLocalSearchParams).mockReturnValue({ orderId: ORDER_ID });
    jest.mocked(authClient.useSession).mockReturnValue({
      data: { user: { id: USER_ID } },
    } as unknown as ReturnType<typeof authClient.useSession>);
    jest.mocked(useWorkspaceContext).mockReturnValue({
      workspaces: [],
      selectedWorkspace: {
        id: WORKSPACE_ID,
        name: 'TEST-ONLY Workspace',
        permissions: [...PERMISSIONS],
      },
      isSelectionReady: true,
      selectWorkspace: jest.fn(),
    } as unknown as ReturnType<typeof useWorkspaceContext>);
  });

  it('passes the order id from the URL, the signed-in user and the selected workspace with its permissions', async () => {
    await renderRoute();

    expect(lastScreenProps()).toMatchObject({
      orderId: ORDER_ID,
      workspace: { userId: USER_ID, workspaceId: WORKSPACE_ID, permissions: [...PERMISSIONS] },
    });
  });

  it('reads nothing while there is no signed-in user', async () => {
    jest.mocked(authClient.useSession).mockReturnValue({
      data: null,
    } as unknown as ReturnType<typeof authClient.useSession>);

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
    jest.mocked(useWorkspaceContext).mockReturnValue({
      workspaces: [],
      selectedWorkspace: undefined,
      isSelectionReady: false,
      selectWorkspace: jest.fn(),
    } as unknown as ReturnType<typeof useWorkspaceContext>);

    await renderRoute();

    expect(OrderDetailScreen).not.toHaveBeenCalled();
  });

  it('goes back when the order was opened from another screen', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(true);
    await renderRoute();

    lastScreenProps()?.onBack?.();

    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('replaces with the inbox when there is no history to return to', async () => {
    jest.mocked(router.canGoBack).mockReturnValue(false);
    await renderRoute();

    lastScreenProps()?.onBack?.();

    expect(router.replace).toHaveBeenCalledWith('/inbox');
    expect(router.back).not.toHaveBeenCalled();
  });
});
