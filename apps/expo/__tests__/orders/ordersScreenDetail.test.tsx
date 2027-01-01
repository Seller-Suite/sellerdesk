import { OrderDetailScreen } from '@repo/orders';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';

import {
  capabilityFor,
  createTransport,
  getActiveClient,
  WORKSPACE_ID,
  createWrapper,
  listedOrder,
} from '../utils/ordersRouteHarness';
import { createOrderDirectoryAuthorityFixture } from '../utils/orderDirectoryAuthorityFixture';
import { buildWindow } from '../utils/quickEditFixtures';

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
let mockSession: MockSession;
// The detail screen is a spy: this suite proves how the landing hosts it, not the detail itself.
jest.mock('@repo/orders', () => ({
  ...jest.requireActual('@repo/orders'),
  OrderDetailScreen: jest.fn(() => null),
}));
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => ({ id: WORKSPACE_ID, permissions: ['orders.read'] }),
  getActiveClient
);
jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../utils/connectionFixture').routeConnection.proof,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: '11111111-1111-4111-8111-111111111111', permissions: ['orders.read'] },
    isSelectionReady: true,
    selectionProof: mockAuthority.selection,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockAuthority.atom;
        },
      },
    },
  },
}));

const LIST_ROW = { name: 'Open order ORD-000001' };
const readySession = (): MockSession => ({
  data: { user: { id: 'detail-user' }, session: { id: 'detail-session', userId: 'detail-user' } },
  isPending: false,
  isRefetching: false,
  error: null,
});
const WIDTHS = [
  ['desktop', 1280],
  ['narrow', 390],
] as const;

/** Mount the actual Orders route over the synthetic transport at the given window width. */
async function setup(width: number) {
  Dimensions.set(buildWindow(width));
  const transport = createTransport({
    capability: () => capabilityFor({ permissions: ['orders.read'] }),
    list: () => [listedOrder()],
    create: async () => Response.json({}, { status: 500 }),
  });
  const harness = createWrapper(transport.fetchMock);
  const view = await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(harness.Wrapper) });
  return {
    ...transport,
    rerender: async () => {
      await act(async () => mockAuthority.notify());
      await view.rerender(<OrdersRoute />);
    },
    lists: () => transport.count('GET', '/orders'),
  };
}

/** The props the landing last handed to the detail screen. */
function detailProps() {
  const calls = jest.mocked(OrderDetailScreen).mock.calls;
  const props = calls[calls.length - 1]?.[0];
  if (!props) throw new Error('Expected the landing to host the order detail.');
  return props;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = readySession();
});

describe.each(WIDTHS)('landing-embedded order detail on %s', (_label, width) => {
  it('hosts the detail under the coherent session scope and returns to a refetched list', async () => {
    const { lists } = await setup(width);
    await fireEvent.press(await screen.findByRole('button', LIST_ROW));
    expect(detailProps()).toMatchObject({
      orderId: listedOrder().id,
      workspace: {
        userId: 'detail-user',
        workspaceId: '11111111-1111-4111-8111-111111111111',
        permissions: ['orders.read'],
      },
    });
    expect(lists()).toBe(1);
    await act(async () => detailProps().onBack?.());
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(lists()).toBe(2);
  });

  it('hides the detail during a readiness outage, restores the same selection and ignores retired handlers', async () => {
    const { lists, rerender } = await setup(width);
    await fireEvent.press(await screen.findByRole('button', LIST_ROW));
    const retained = detailProps();
    mockSession = { ...readySession(), isRefetching: true };
    await rerender();
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    await act(async () => {
      retained.onBack?.();
      retained.onAccessLost?.();
    });
    expect(lists()).toBe(1);
    mockSession = readySession();
    await rerender();
    await waitFor(() => expect(detailProps().onBack).not.toBe(retained.onBack));
    await act(async () => retained.onBack?.());
    expect(lists()).toBe(1);
    await act(async () => detailProps().onBack?.());
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(lists()).toBe(2);
  });

  it('ignores a back handler retained after the detail was closed', async () => {
    const { lists } = await setup(width);
    await fireEvent.press(await screen.findByRole('button', LIST_ROW));
    const retained = detailProps();
    await act(async () => retained.onBack?.());
    await screen.findByRole('button', LIST_ROW);
    expect(lists()).toBe(2);
    await act(async () => retained.onBack?.());
    expect(lists()).toBe(2);
  });
});
