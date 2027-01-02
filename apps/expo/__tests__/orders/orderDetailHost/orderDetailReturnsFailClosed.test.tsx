import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import { AppState, Dimensions } from 'react-native';

import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import OrdersRoute from '@/app/(workspace)/orders';
import { RETURN_STOCK_ENABLED } from '@/orders/orderDetailHost/constants';

import {
  LISTED_ORDER_ID,
  MEMBER_ID,
  WORKSPACE_ID,
  PERMISSIONS,
  capabilityFor,
  getActiveClient,
  createTransport,
  createWrapper,
  createdOrderBody,
  listedOrder,
} from '../../utils/ordersRouteHarness';
import { createOrderDirectoryAuthorityFixture } from '../../utils/orderDirectoryAuthorityFixture';
import { buildWindow } from '../../utils/quickEditFixtures';

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
let mockSession: MockSession;
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => ({ id: WORKSPACE_ID, permissions: PERMISSIONS }),
  getActiveClient
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));
// The real detail screen runs here; only routing, session and workspace are synthetic.
jest.mock('expo-router', () => ({
  ...jest.requireActual('../../utils/customerRouterMock').expoRouterModule,
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn() },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: {
      id: '11111111-1111-4111-8111-111111111111',
      permissions: ['orders.read', 'orders.create', 'inbox.read', 'products.read'],
    },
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

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WIDTHS = [
  ['desktop', 1280],
  ['narrow', 390],
] as const;

/** A received return, the one state in which a restock would otherwise be offered. */
function receivedReturnDetail() {
  return {
    order: {
      ...createdOrderBody().order,
      id: LISTED_ORDER_ID,
      status: 'delivered',
      fulfilmentStatus: 'delivered',
      returnStatus: 'received',
      payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 900 },
    },
  };
}

/** Transport that serves the listed order and a received-return detail, recording every call. */
function buildTransport() {
  const transport = createTransport({
    capability: () => capabilityFor(),
    list: () => [listedOrder()],
    create: async () => Response.json({}, { status: 500 }),
    detail: receivedReturnDetail,
  });
  const original = transport.fetchMock.getMockImplementation()!;
  transport.fetchMock.mockImplementation(async (input, init) => {
    const response = await original(input, init);
    if (!String(input).endsWith('/return-position/actor-bound') || init?.method !== 'POST')
      return response;
    expect(JSON.parse(String(init.body))).toEqual({
      expectedMemberId: MEMBER_ID,
      expectedUserId: USER_ID,
    });
    const { order } = receivedReturnDetail();
    return Response.json(
      {
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        userId: USER_ID,
        position: {
          orderId: order.id,
          orderVersion: order.version,
          status: order.status,
          fulfilmentStatus: order.fulfilmentStatus,
          returnStatus: order.returnStatus,
          ledger: 'deducted',
          restockOpen: true,
          lines: order.items.map((item) => ({
            orderItemId: item.lineId,
            orderedQuantity: item.quantity,
            deductedQuantity: item.quantity,
            restockedQuantity: null,
          })),
        },
      },
      { headers: { 'cache-control': 'private, no-store' } }
    );
  });
  return transport;
}

/** The read-only actor-bound path must never mount a restock writer. */
function expectFailClosed(transport: ReturnType<typeof buildTransport>) {
  expect(screen.getByTestId('return-stock-read-only')).toBeOnTheScreen();
  expect(screen.queryByTestId('return-stock-record')).toBeNull();
  expect(screen.queryByTestId('restock-form')).toBeNull();
  expect(transport.calls.filter((call) => call.path.endsWith('/return-position'))).toHaveLength(0);
  expect(
    transport.calls.filter((call) => call.path.endsWith('/return-position/actor-bound'))
  ).toHaveLength(1);
  expect(transport.calls.filter((call) => call.path.includes('/restock'))).toHaveLength(0);
  expect(
    transport.calls.filter(
      (call) =>
        call.method !== 'GET' &&
        call.method !== 'HEAD' &&
        !call.path.endsWith('/return-position/actor-bound')
    )
  ).toEqual([]);
}

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
afterEach(() => {
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});
beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  mockSession = {
    data: { user: { id: USER_ID }, session: { id: 'rs-session', userId: USER_ID } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  jest.mocked(useLocalSearchParams).mockReturnValue({ orderId: LISTED_ORDER_ID });
});

it('ships with the return stock record hard-false', () => {
  expect(RETURN_STOCK_ENABLED).toBe(false);
});

describe.each(WIDTHS)(
  'actor-bound return read-only and restock fail-closed on %s',
  (_label, width) => {
    it('on the deep link route', async () => {
      Dimensions.set(buildWindow(width));
      const transport = buildTransport();
      const { Wrapper } = createWrapper(transport.fetchMock);
      await render(<OrderDetailRoute />, { wrapper: mockAuthority.wrap(Wrapper) });
      await waitFor(() => expect(screen.getByTestId('order-return')).toBeOnTheScreen());
      await waitFor(() => expect(screen.getByTestId('return-stock-read-only')).toBeOnTheScreen());
      expectFailClosed(transport);
    });

    it('in the detail embedded in the Orders landing', async () => {
      Dimensions.set(buildWindow(width));
      const transport = buildTransport();
      const { Wrapper } = createWrapper(transport.fetchMock);
      await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(Wrapper) });
      await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
      await waitFor(() => expect(screen.getByTestId('order-return')).toBeOnTheScreen());
      await waitFor(() => expect(screen.getByTestId('return-stock-read-only')).toBeOnTheScreen());
      expectFailClosed(transport);
    });
  }
);
