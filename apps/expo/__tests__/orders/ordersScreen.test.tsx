import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ApiError, createApiClient } from '@repo/api-client';
import { Dimensions, Platform } from 'react-native';
import { ThemeModeProvider, type MenuItem, type MenuProps } from '@repo/ui';
import { useState, type PropsWithChildren } from 'react';

import OrdersRoute from '@/app/(workspace)/orders';
import { buildWindow } from '../utils/quickEditFixtures';
import { createOrderDirectoryAuthorityFixture } from '../utils/orderDirectoryAuthorityFixture';

const mockStatusMenus: MenuItem[][] = [];
// Keep the real menu and rendering; record the plain item callback so tests can deliberately
// invoke it after its owner unmounts, which normal fireEvent correctly refuses to do.
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Menu: (props: MenuProps) => {
      if (props.isOpen && props.title?.startsWith('Order ')) mockStatusMenus.push(props.items);
      return <actual.Menu {...props} />;
    },
  };
});

/** Captures the same actual detail callback supplied to the shared menu. */
function retainStatusDetail() {
  const item = mockStatusMenus.at(-1)?.find((candidate) => candidate.key === 'openDetail');
  if (!item) throw new Error('Expected the live order status detail item.');
  return item.onPress;
}

const mockList = jest.fn();
const mockSearch = jest.fn();
const mockDetail = jest.fn();
const mockConfirm = jest.fn();
const mockProcess = jest.fn();
const mockCancel = jest.fn();
let mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockAuthority.selection,
  }),
}));
type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
// A coherent session: the user and the session record name the same account and nothing is revalidating.
const readySession = (sessionId = 'test-session'): MockSession => ({
  data: { user: { id: 'test-user' }, session: { id: sessionId, userId: 'test-user' } },
  isPending: false,
  isRefetching: false,
  error: null,
});
let mockSession: MockSession = readySession();
const mockClient = () =>
  createApiClient('https://orders.test', {
    fetch: () => Promise.reject(new Error('Unexpected test transport request')),
  });
let mockTransport = mockClient();
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => mockWorkspace,
  () => mockTransport
);
jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/orders/createOrderEntry/connection', () => ({
  ...jest.requireActual('@/orders/createOrderEntry/connection'),
  createOrderConnectionProof: jest.requireActual('../utils/connectionFixture').routeConnection
    .proof,
}));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../utils/connectionFixture').routeConnection.proof,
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
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockTransport,
  getWorkspaceWriteCapabilities: async () => ({
    workspaceId: mockWorkspace.id,
    memberId: '22222222-2222-4222-8222-222222222222',
    currency: 'INR',
    permissions: mockWorkspace.permissions,
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  }),
  listOrders: (...args: unknown[]) => mockList(...args),
  searchOrders: (...args: unknown[]) => mockSearch(...args),
  getOrderDetail: (...args: unknown[]) => mockDetail(...args),
  confirmOrder: (...args: unknown[]) => mockConfirm(...args),
  processOrder: (...args: unknown[]) => mockProcess(...args),
  cancelOrder: (...args: unknown[]) => mockCancel(...args),
}));

const row = {
  id: '11111111-1111-4111-8111-111111111111',
  customerId: '22222222-2222-4222-8222-222222222222',
  conversationId: null,
  lineCount: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  orderNumber: 'ORD-000001',
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  unitCount: 1,
  totalMinor: 10000,
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 10000 },
};
const detail = {
  ...row,
  version: 1,
  customerId: row.customerId,
  fulfilmentMethod: 'courier',
  conversationId: null,
  returnStatus: 'none',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  items: [],
  totals: {
    subtotalMinor: 10000,
    discountMinor: 0,
    taxMinor: 0,
    shippingMinor: 0,
    totalMinor: 10000,
  },
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 10000 },
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550101',
    line1: 'TEST-ONLY Address',
    city: 'TEST City',
    state: 'TEST',
    postalCode: '00000',
    country: 'US',
  },
  notes: null,
};

/** Uses the real route and React Query with a fake authenticated transport. */
function TransportWrapper({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
      })
  );
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

const Wrapper = mockAuthority.wrap(TransportWrapper);

beforeEach(() => {
  jest.clearAllMocks();
  mockStatusMenus.length = 0;
  Dimensions.set(buildWindow(390));
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
  mockSession = readySession();
  mockTransport = mockClient();
  mockList.mockResolvedValue({ items: [row], nextCursor: null });
  mockSearch.mockResolvedValue({ items: [], nextCursor: null });
  mockDetail.mockResolvedValue(detail);
});

it('opens the lifecycle detail for a read-only member and resets it when the workspace changes', async () => {
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  expect(await screen.findByText('TEST-ONLY Recipient')).toBeOnTheScreen();
  expect(mockDetail.mock.calls[0]?.[1]).toEqual({
    workspaceId: 'workspace-test-1',
    orderId: row.id,
  });
  mockWorkspace = { id: 'workspace-test-2', permissions: ['orders.read'] };
  mockList.mockResolvedValue({ items: [], nextCursor: null });
  await view.rerender(<OrdersRoute />);
  expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
});

it('runs the permitted lifecycle action from the actual Orders list and refetches the server state', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'orders.create'] };
  mockList.mockResolvedValue({ items: [row], nextCursor: null });
  mockConfirm.mockImplementation(async () => {
    const confirmed = { ...detail, status: 'confirmed', version: 2 };
    mockDetail.mockResolvedValue(confirmed);
    return confirmed;
  });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Confirm order' }));
  await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1));
  expect(mockConfirm.mock.calls[0]?.[1]).toMatchObject({
    workspaceId: 'workspace-test-1',
    orderId: row.id,
  });
  expect(await screen.findByRole('button', { name: 'Start processing' })).toBeEnabled();
});

it('requests exact filters and a cursor, without creating orders', async () => {
  mockList
    .mockResolvedValueOnce({ items: [row], nextCursor: 'test-next' })
    .mockResolvedValue({ items: [], nextCursor: null });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more orders' }));
  await waitFor(() => expect(mockList.mock.calls[1]?.[2]).toMatchObject({ cursor: 'test-next' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Confirmed' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({ status: 'confirmed' })
  );
});

it('shows a permission error without querying a workspace not authorized for order reads', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: [] };
  await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'You do not have access to orders in this workspace.'
  );
  expect(mockList).not.toHaveBeenCalled();
});

it('shows a retryable list failure rather than rendering an empty state', async () => {
  mockList
    .mockRejectedValueOnce(new Error('TEST-ONLY network error'))
    .mockResolvedValue({ items: [], nextCursor: null });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load orders.');
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
});

it('submits wildcard search only explicitly and pages using the search endpoint, then clears back to the list', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'inbox.read'] };
  mockSearch
    .mockResolvedValueOnce({ items: [row], nextCursor: 'test-search-next' })
    .mockResolvedValue({ items: [], nextCursor: null });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  const input = await screen.findByLabelText('Search orders');
  await fireEvent.changeText(input, 'TEST-ONLY %_ Product');
  expect(mockSearch).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls[0]?.[2]).toMatchObject({
      search: 'TEST-ONLY %_ Product',
      limit: 25,
    })
  );
  expect(mockList).toHaveBeenCalledTimes(1);
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more orders' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls[1]?.[2]).toMatchObject({
      search: 'TEST-ONLY %_ Product',
      cursor: 'test-search-next',
    })
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Confirmed' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls.at(-1)?.[2]).toMatchObject({
      search: 'TEST-ONLY %_ Product',
      status: 'confirmed',
      cursor: undefined,
    })
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({
      status: 'confirmed',
      orderNumber: undefined,
      cursor: undefined,
    })
  );
  expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
  expect(screen.getByLabelText('Search orders')).toHaveDisplayValue('');
});

it('keeps a full order number exact and rejects a short wildcard before transport', async () => {
  await render(<OrdersRoute />, { wrapper: Wrapper });
  const input = await screen.findByLabelText('Search orders');
  await fireEvent.changeText(input, 'ab');
  expect(screen.getByRole('button', { name: 'Find order' })).toBeDisabled();
  expect(mockSearch).not.toHaveBeenCalled();
  await fireEvent.changeText(input, 'ord-000001');
  await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({ orderNumber: 'ORD-000001' })
  );
  expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
  expect(mockSearch).not.toHaveBeenCalled();
});

it('drops private search state on a changed permission set, without reissuing the old query', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'inbox.read'] };
  mockSearch.mockResolvedValue({
    items: [{ ...row, orderNumber: 'ORD-000002' }],
    nextCursor: null,
  });
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'TEST-ONLY Recipient');
  await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
  expect(await screen.findByRole('button', { name: 'Open order ORD-000002' })).toBeOnTheScreen();
  expect(mockSearch).toHaveBeenCalledTimes(1);
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
  mockList.mockResolvedValue({ items: [], nextCursor: null });
  await view.rerender(<OrdersRoute />);
  expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
  expect(screen.getByLabelText('Search orders')).toHaveDisplayValue('');
  expect(screen.queryByRole('button', { name: 'Open order ORD-000002' })).toBeNull();
  expect(mockSearch).toHaveBeenCalledTimes(1);
});

it('uses exact queue filters and restarts pagination when another queue or order status is selected', async () => {
  mockList
    .mockResolvedValueOnce({ items: [row], nextCursor: 'test-unfiltered-cursor' })
    .mockResolvedValue({ items: [], nextCursor: null });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'To pack' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({
      status: 'processing',
      fulfilmentStatus: 'unfulfilled',
      cursor: undefined,
    })
  );
  expect(screen.getByRole('button', { name: 'To pack' })).toBeSelected();
  expect(await screen.findByText('No matching orders')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'To ship' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({
      status: 'processing',
      fulfilmentStatus: 'packed',
      cursor: undefined,
    })
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Confirmed' }));
  await waitFor(() =>
    expect(mockList.mock.calls.at(-1)?.[2]).toEqual({
      limit: 25,
      status: 'confirmed',
      orderNumber: undefined,
      cursor: undefined,
    })
  );
  expect(screen.getByRole('button', { name: 'To ship' })).not.toBeSelected();
  expect(await screen.findByText('No matching orders')).toBeOnTheScreen();
});

it('combines a return queue with the submitted private search, displays the exact return state, and clears on All', async () => {
  mockSearch.mockResolvedValue({
    items: [{ ...row, returnStatus: 'requested' }],
    nextCursor: null,
  });
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'TEST-ONLY product');
  await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Return requests' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls.at(-1)?.[2]).toMatchObject({
      search: 'TEST-ONLY product',
      returnStatus: 'requested',
      cursor: undefined,
    })
  );
  expect(await screen.findByText('Return: Requested')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Unpaid' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls.at(-1)?.[2]).toMatchObject({
      search: 'TEST-ONLY product',
      paymentStatus: 'unpaid',
      cursor: undefined,
    })
  );
  expect(mockSearch.mock.calls.at(-1)?.[2]).not.toHaveProperty('returnStatus');
  await fireEvent.press(screen.getByRole('button', { name: 'All' }));
  await waitFor(() =>
    expect(mockSearch.mock.calls.at(-1)?.[2]).toEqual({
      limit: 25,
      status: undefined,
      orderNumber: undefined,
      search: 'TEST-ONLY product',
      cursor: undefined,
    })
  );
  expect(await screen.findByText('Return: Requested')).toBeOnTheScreen();
});

const STATUS_TRIGGER = 'Order status ORD-000001, currently New';

it.each([390, 800, 1280])(
  'opens a detail-only status menu on %ipx web even with create permission',
  async (width) => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        activeElement: null,
        contains: () => true,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        body: {
          style: { overflow: '' },
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        },
        documentElement: { dataset: {} },
      },
    });
    Dimensions.set(buildWindow(width));
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'orders.create'] };
    try {
      await render(<OrdersRoute />, { wrapper: Wrapper });
      expect(
        await screen.findByRole('button', { name: 'Open order ORD-000001' })
      ).toBeOnTheScreen();
      await fireEvent.press(await screen.findByRole('button', { name: STATUS_TRIGGER }));
      expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
        'Open order details',
      ]);
      expect(screen.queryByRole('menuitem', { name: 'Confirm order' })).toBeNull();
      expect(screen.queryByRole('menuitem', { name: 'Cancel order' })).toBeNull();
      if (width === 390) expect(screen.getByTestId('bottom-sheet-surface')).toBeOnTheScreen();
      else expect(screen.queryByTestId('bottom-sheet-surface')).toBeNull();
      expect(mockDetail).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('menuitem', { name: 'Open order details' }));
      expect(await screen.findByText('TEST-ONLY Recipient')).toBeOnTheScreen();
      expect(mockDetail.mock.calls[0]?.[1]).toEqual({
        workspaceId: 'workspace-test-1',
        orderId: row.id,
      });
      expect(mockConfirm).not.toHaveBeenCalled();
      expect(mockProcess).not.toHaveBeenCalled();
      expect(mockCancel).not.toHaveBeenCalled();
    } finally {
      await act(async () => cleanup());
      platform.restore();
      Reflect.deleteProperty(globalThis, 'document');
    }
  }
);

it.each([401, 403, 404])(
  'closes the whole list on %i during paging and refuses retained detail actions',
  async (status) => {
    let refusePage: (reason: ApiError) => void = () => undefined;
    mockList
      .mockResolvedValueOnce({ items: [row], nextCursor: 'test-page' })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refusePage = reject;
          })
      );
    const view = await render(<OrdersRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more orders' }));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
    await fireEvent.press(await screen.findByRole('button', { name: STATUS_TRIGGER }));
    const retained = retainStatusDetail();
    await act(async () => refusePage(new ApiError(status, 'refused', 'Private response text')));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Order access changed. Reopen the workspace and try again.'
    );
    expect(screen.queryByText('Private response text')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open order ORD-000001' })).toBeNull();
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await act(async () => retained());
    expect(mockDetail).not.toHaveBeenCalled();
    await view.rerender(<OrdersRoute />);
    expect(mockList).toHaveBeenCalledTimes(2);
  }
);

it('ignores retained status menu callbacks from another filter or workspace visit', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'orders.create'] };
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: STATUS_TRIGGER }));
  const oldMenu = retainStatusDetail();
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  await fireEvent.press(screen.getByRole('button', { name: 'New' }));
  await waitFor(() => expect(mockList.mock.calls.at(-1)?.[2]).toMatchObject({ status: 'new' }));
  await screen.findByRole('button', { name: STATUS_TRIGGER });
  await act(async () => {
    oldMenu();
  });
  expect(mockDetail).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByRole('button', { name: STATUS_TRIGGER }));
  const oldScopeMenu = retainStatusDetail();
  mockWorkspace = { id: 'workspace-test-2', permissions: ['orders.read'] };
  await view.rerender(<OrdersRoute />);
  await screen.findByRole('button', { name: STATUS_TRIGGER });
  await act(async () => oldScopeMenu());
  expect(mockDetail).not.toHaveBeenCalled();
});

/** A list request the test settles later, standing in for a real in-flight network call. */
function deferListRequest() {
  const settle: { resolve: (page: unknown) => void; reject: (reason: unknown) => void } = {
    resolve: () => undefined,
    reject: () => undefined,
  };
  mockList.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        settle.resolve = resolve;
        settle.reject = reject;
      })
  );
  return settle;
}

const REFUSAL_TEXT = 'Order access changed. Reopen the workspace and try again.';
const OPEN_ROW = { name: 'Open order ORD-000001' };
const refusal = (status = 403) => new ApiError(status, 'refused', 'Private text');

it.each([401, 403, 404])(
  'treats a late real %i from a retired filter as a refusal for the same visit',
  async (status) => {
    const filterA = deferListRequest();
    await render(<OrdersRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByRole('button', { name: 'Confirmed' }));
    expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
    await act(async () => filterA.reject(refusal(status)));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
    expect(screen.queryByRole('button', OPEN_ROW)).toBeNull();
    expect(screen.queryByLabelText('Search orders')).toBeNull();
    expect(screen.queryByText('Private text')).toBeNull();
  }
);

it('closes an open detail on a late real 403 from an in-flight page and never shows it again', async () => {
  mockList.mockResolvedValueOnce({ items: [row], nextCursor: 'test-page' });
  const nextPage = deferListRequest();
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more orders' }));
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  await fireEvent.press(screen.getByRole('button', OPEN_ROW));
  expect(await screen.findByText('TEST-ONLY Recipient')).toBeOnTheScreen();
  await act(async () => nextPage.reject(refusal()));
  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
  expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
});

it('ignores a late refusal from a retired session scope', async () => {
  const oldScope = deferListRequest();
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
  mockSession = readySession('test-session-2');
  await view.rerender(<OrdersRoute />);
  expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
  await act(async () => oldScope.reject(refusal()));
  expect(screen.getByRole('button', OPEN_ROW)).toBeOnTheScreen();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('ignores an ordinary transient failure from a retired filter', async () => {
  const filterA = deferListRequest();
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Confirmed' }));
  expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
  await act(async () => filterA.reject(new Error('TEST-ONLY aborted')));
  expect(screen.getByRole('button', OPEN_ROW)).toBeOnTheScreen();
  expect(screen.queryByText(REFUSAL_TEXT)).toBeNull();
});

it.each([
  ['session', () => (mockSession = readySession('test-session-2'))],
  ['transport', () => (mockTransport = mockClient())],
  ['workspace', () => (mockWorkspace = { id: 'workspace-test-2', permissions: ['orders.read'] })],
  [
    'permissions',
    () => (mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'inbox.read'] }),
  ],
])('retires a latched refusal when the %s genuinely changes', async (_label, change) => {
  mockList.mockRejectedValueOnce(refusal());
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
  change();
  await view.rerender(<OrdersRoute />);
  expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
  expect(screen.queryByText(REFUSAL_TEXT)).toBeNull();
});

it.each([
  ['pending', { isPending: true }],
  ['errored', { error: new Error('TEST-ONLY session error') }],
])(
  'hides rows, menu and detail while the retained session is %s, then restores a fresh list',
  async (_label, outage) => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'orders.create'] };
    const view = await render(<OrdersRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', { name: STATUS_TRIGGER }));
    const retained = retainStatusDetail();
    mockSession = { ...readySession(), ...outage };
    await view.rerender(<OrdersRoute />);
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', OPEN_ROW)).toBeNull();
    expect(screen.queryByLabelText('Search orders')).toBeNull();
    expect(screen.queryByRole('menuitem')).toBeNull();
    await act(async () => retained());
    expect(mockDetail).not.toHaveBeenCalled();
    mockSession = readySession();
    await view.rerender(<OrdersRoute />);
    expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
  }
);

it('shows the permission alert only once the session is ready', async () => {
  mockWorkspace = { id: 'workspace-test-1', permissions: [] };
  mockSession = { ...readySession(), isPending: true };
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
  mockSession = readySession();
  await view.rerender(<OrdersRoute />);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'You do not have access to orders in this workspace.'
  );
  expect(mockList).not.toHaveBeenCalled();
});

it('does not start a read without a session id or a signed-in user', async () => {
  mockSession = {
    data: { user: { id: 'test-user' }, session: undefined as never },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
  mockSession = { data: null, isPending: false, isRefetching: false, error: null };
  await view.rerender(<OrdersRoute />);
  expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
  expect(mockList).not.toHaveBeenCalled();
});

it('keeps the refusal latch through a same-identity readiness outage without another read', async () => {
  mockList.mockRejectedValueOnce(refusal());
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
  mockSession = { ...readySession(), isPending: true };
  await view.rerender(<OrdersRoute />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
  mockSession = readySession();
  await view.rerender(<OrdersRoute />);
  expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
  expect(screen.queryByRole('button', OPEN_ROW)).toBeNull();
  expect(mockList).toHaveBeenCalledTimes(1);
});

it('latches a real 403 that lands during a same-identity readiness outage', async () => {
  const inFlight = deferListRequest();
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
  mockSession = { ...readySession(), error: new Error('TEST-ONLY session error') };
  await view.rerender(<OrdersRoute />);
  await act(async () => inFlight.reject(refusal()));
  mockSession = readySession();
  await view.rerender(<OrdersRoute />);
  expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL_TEXT);
  expect(screen.queryByRole('button', OPEN_ROW)).toBeNull();
  expect(mockList).toHaveBeenCalledTimes(1);
});

it('keeps the list when one order detail is gone, instead of latching the whole list as refused', async () => {
  mockDetail.mockRejectedValue(new ApiError(404, 'not_found', 'Private text'));
  await render(<OrdersRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', OPEN_ROW));
  expect(await screen.findByTestId('order-detail-read-error')).toBeOnTheScreen();
  expect(screen.queryByText(REFUSAL_TEXT)).toBeNull();
  mockDetail.mockResolvedValue(detail);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
  expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
  expect(screen.queryByText(REFUSAL_TEXT)).toBeNull();
});

/** Uses the default cache lifetime, unlike Wrapper, so a retired detail would linger if it were not removed. */
function renderWithRetainingCache() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 60_000 } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
  return { client, wrapper: mockAuthority.wrap(wrapper) };
}

const privateOrderQueries = (client: QueryClient, kind: string) =>
  client.getQueryCache().findAll({ queryKey: ['orders', kind] });

it.each([
  ['a session outage', () => (mockSession = { ...readySession(), isPending: true })],
  ['a session change', () => (mockSession = readySession('test-session-2'))],
  ['a transport change', () => (mockTransport = mockClient())],
])('removes cached order details and payment history on %s', async (_label, change) => {
  const { client, wrapper } = renderWithRetainingCache();
  try {
    const view = await render(<OrdersRoute />, { wrapper });
    await fireEvent.press(await screen.findByRole('button', OPEN_ROW));
    expect(await screen.findByText('TEST-ONLY Recipient')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', OPEN_ROW)).toBeOnTheScreen();
    expect(privateOrderQueries(client, 'detail').length).toBeGreaterThan(0);
    change();
    await view.rerender(<OrdersRoute />);
    expect(privateOrderQueries(client, 'detail')).toHaveLength(0);
    expect(privateOrderQueries(client, 'payment-history')).toHaveLength(0);
    mockSession = readySession(mockSession.data?.session.id);
    await view.rerender(<OrdersRoute />);
    mockDetail.mockImplementation(() => new Promise(() => undefined));
    await fireEvent.press(await screen.findByRole('button', OPEN_ROW));
    expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
  } finally {
    await act(async () => cleanup());
    client.clear();
  }
});
