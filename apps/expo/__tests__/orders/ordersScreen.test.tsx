import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { ThemeModeProvider } from '@repo/ui';
import { useState, type PropsWithChildren } from 'react';

import OrdersRoute from '@/app/(workspace)/orders';

const mockList = jest.fn();
const mockSearch = jest.fn();
const mockDetail = jest.fn();
const mockConfirm = jest.fn();
let mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'test-user' } } }) },
}));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => ({}),
  listOrders: (...args: unknown[]) => mockList(...args),
  searchOrders: (...args: unknown[]) => mockSearch(...args),
  getOrderDetail: (...args: unknown[]) => mockDetail(...args),
  confirmOrder: (...args: unknown[]) => mockConfirm(...args),
}));

const row = {
  id: 'test-order',
  orderNumber: 'ORD-000001',
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  unitCount: 1,
  totalMinor: 10000,
  payment: { remainingMinor: 10000 },
};
const detail = {
  ...row,
  version: 1,
  customerId: 'test-customer',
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
function Wrapper({ children }: PropsWithChildren) {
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

beforeEach(() => {
  jest.clearAllMocks();
  mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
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
    orderId: 'test-order',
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
    orderId: 'test-order',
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
