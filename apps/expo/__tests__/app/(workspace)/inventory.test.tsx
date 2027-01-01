import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission, StockHistoryItem, StockHistoryResponse } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useEffect, useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions } from 'react-native';

import InventoryRoute from '@/app/(workspace)/inventory';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { resetRouterMock } from '../../utils/customerRouterMock';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
const mockNativeReadProof = { getSnapshot: () => 1, subscribe: () => () => undefined };
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeReadProof,
}));

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const OTHER_VARIANT = '55555555-5555-4555-8555-555555555555';
const MOVEMENT = '66666666-6666-4666-8666-666666666666';
const ADJUSTMENT = '77777777-7777-4777-8777-777777777777';
const REDACTED = '88888888-8888-4888-8888-888888888888';
const ALL_PERMISSIONS: Permission[] = [
  'products.read',
  'products.write',
  'orders.read',
  'members.view',
];
let mockWorkspace: { id: string; permissions: Permission[] } | undefined;
let mockUser: string | undefined;
let mockSession: string | undefined;
let mockReady: boolean;
let mockPending = false;
let mockSessionError: Error | undefined;

// The route test bypasses the Expo navigator and its safe-area provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
let mockSelection = createWorkspaceSelectionProof();
function mockSessionSnapshot() {
  return {
    isPending: mockPending,
    isRefetching: false,
    error: mockSessionError,
    data: mockUser
      ? {
          user: { id: mockUser },
          session: mockSession ? { id: mockSession, userId: mockUser } : undefined,
        }
      : undefined,
  };
}
let root = createRootSessionProofFixture(mockSessionSnapshot);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockReady,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: () => mockSessionSnapshot() },
}));

const variant = {
  id: VARIANT,
  productId: PRODUCT,
  productName: 'TEST-ONLY shirt',
  label: 'TEST-ONLY Blue',
  sku: 'TEST-SKU',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};
const row: StockHistoryItem = {
  id: MOVEMENT,
  kind: 'deduct',
  source: 'order',
  occurredAt: '2026-12-30T10:00:00.000Z',
  variant: {
    id: VARIANT,
    productId: PRODUCT,
    productName: variant.productName,
    variantLabel: variant.label,
    sku: variant.sku,
  },
  onHandDelta: -2,
  reservedDelta: -2,
  availableDelta: 0,
  availableBefore: null,
  availableAfter: null,
  order: { id: ADJUSTMENT, orderNumber: 'ORD-000001' },
  actor: { memberId: REDACTED, displayName: 'TEST-ONLY actor' },
  note: null,
};
const adjustment: StockHistoryItem = {
  ...row,
  id: ADJUSTMENT,
  kind: 'adjustment',
  source: 'manual_adjustment',
  onHandDelta: 3,
  reservedDelta: 0,
  availableDelta: 3,
  order: null,
  note: 'TEST-ONLY note',
};
const redacted: StockHistoryItem = { ...row, id: REDACTED, order: null, actor: null, note: null };
const page: StockHistoryResponse = {
  items: [row, adjustment],
  access: { order: true, actor: true, note: true },
  nextCursor: null,
};
const hiddenPage: StockHistoryResponse = {
  items: [redacted],
  access: { order: false, actor: false, note: false },
  nextCursor: null,
};

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
let transport: ReturnType<typeof createApiClient>;
let serveHistory: (url: URL, init?: RequestInit) => Promise<Response>;
let serveStock: (url: URL) => Promise<Response>;
const historyCalls = () =>
  fetchMock.mock.calls.filter(([url]) =>
    new URL(String(url)).pathname.endsWith('/inventory/stock-movements')
  );
const stockCalls = () =>
  fetchMock.mock.calls.filter(([url]) =>
    new URL(String(url)).pathname.endsWith('/products/variants')
  );

function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  );
  useEffect(() => () => queryClient.clear(), [queryClient]);
  // These legacy screen tests now mount a real canonical synthetic root and selection receipt.
  // Do not infer proof from the rendered workspace or weaken the production admission.
  useLayoutEffect(() => {
    const prior = mockSelection.proof.getSnapshot();
    if (
      mockPending ||
      mockSessionError ||
      !mockReady ||
      !mockUser ||
      !mockSession ||
      !mockWorkspace
    ) {
      if (prior) mockSelection.retire();
    } else {
      const fingerprint = [...mockWorkspace.permissions].sort().join(',');
      if (
        prior?.workspaceId !== mockWorkspace.id ||
        prior.permissionFingerprint !== fingerprint ||
        prior.authority?.userId !== mockUser ||
        prior.authority.sessionId !== mockSession ||
        prior.authority.client !== transport
      )
        mockSelection.commit(mockWorkspace.id, fingerprint, {
          userId: mockUser,
          sessionId: mockSession,
          client: transport,
        });
    }
    root.notify();
  });
  const Root = root.Wrapper;
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={transport}>
          <Root>{children}</Root>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  mockSelection = createWorkspaceSelectionProof();
  root = createRootSessionProofFixture(mockSessionSnapshot);
  const wide = { width: 1280, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: wide, screen: wide });
  mockWorkspace = { id: WORKSPACE, permissions: ALL_PERMISSIONS };
  mockUser = 'TEST-ONLY user';
  mockSession = 'TEST-ONLY session';
  mockReady = true;
  mockPending = false;
  mockSessionError = undefined;
  serveStock = async () => Response.json({ items: [variant], cursor: null });
  serveHistory = async () => Response.json(page);
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/products/variants')) return serveStock(url);
    if (url.pathname.endsWith('/inventory/stock-movements')) return serveHistory(url, init);
    throw new Error('Unexpected test request');
  });
  transport = createApiClient('http://api.test', { fetch: fetchMock });
});
afterAll(() => {
  Dimensions.set({ window: windowBefore, screen: screenBefore });
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});

async function openVariantHistory() {
  await fireEvent.press(await screen.findByRole('button', { name: /TEST-ONLY Blue\. On hand/ }));
  // The adjustment mount is hard-false (see STOCK_ADJUSTMENT_MOUNT_ENABLED): no action, no capability read.
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'View history' }));
}

it('mounts real stock and history from the route, filters the actual typed GET by selected variant, and returns to stock', async () => {
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openVariantHistory();
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.getByText('On hand change: -2')).toBeOnTheScreen();
  expect(screen.getByText('Reserved change: -2')).toBeOnTheScreen();
  expect(screen.getByText('Available change: 0')).toBeOnTheScreen();
  expect(
    screen.getByText('Recorded stock changes only. Before and after balances are not available.')
  ).toBeOnTheScreen();
  expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen();
  const [url, init] = historyCalls()[0]!;
  expect(new URL(String(url)).pathname).toBe(
    `/api/workspaces/${WORKSPACE}/inventory/stock-movements`
  );
  expect(Object.fromEntries(new URL(String(url)).searchParams)).toEqual({
    limit: '25',
    variantId: VARIANT,
  });
  expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
  expect(await screen.findByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  expect(fetchMock.mock.calls.every(([, request]) => request?.method === 'GET')).toBe(true);
});

it('pages unfiltered history with the opaque server cursor and redacts earlier rows when a later page loses optional permissions', async () => {
  serveHistory = async (url) =>
    Response.json(
      url.searchParams.has('cursor') ? hiddenPage : { ...page, nextCursor: 'server-cursor_1' }
    );
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.getAllByText('Recorded by: TEST-ONLY actor')).toHaveLength(2);
  expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more movements' }));
  await waitFor(() => expect(screen.queryByText('Order: ORD-000001')).toBeNull());
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  expect(Object.fromEntries(new URL(String(historyCalls()[1]![0])).searchParams)).toEqual({
    limit: '25',
    cursor: 'server-cursor_1',
  });
  expect(screen.queryByRole('button', { name: 'Load more movements' })).toBeNull();
});

it('requires a successful history refresh before loading more but allows next-page retry', async () => {
  const firstPage = { ...page, nextCursor: 'server-cursor_1' };
  serveHistory = async () => Response.json(firstPage);
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  const failure = () =>
    Response.json({ error: { code: 'internal_error', message: 'Failure' } }, { status: 500 });
  serveHistory = async () => failure();
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh history' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not refresh history. Showing last loaded movements.'
  );
  expect(screen.getByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Load more movements' })).toBeNull();
  serveHistory = async (url) =>
    url.searchParams.has('cursor') ? failure() : Response.json(firstPage);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  const loadMore = await screen.findByRole('button', { name: 'Load more movements' });
  expect(new URL(String(historyCalls().at(-1)![0])).searchParams.has('cursor')).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
  await fireEvent.press(loadMore);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more movements.');
  serveHistory = async () => Response.json(hiddenPage);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(new URL(String(historyCalls().at(-1)![0])).searchParams.get('cursor')).toBe(
    'server-cursor_1'
  );
});

it('keeps history loading, initial error, retry, rows, refresh and back in one scrolling surface at 667 × 375', async () => {
  const landscape = { width: 667, height: 375, scale: 1, fontScale: 1 };
  Dimensions.set({ window: landscape, screen: landscape });
  let rejectFirst!: (response: Response) => void;
  serveHistory = async () =>
    new Promise<Response>((resolve) => {
      rejectFirst = resolve;
    });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  const list = screen.getByLabelText('Stock movements');
  const controls = within(list);
  expect(controls.getByRole('button', { name: 'Back to inventory' })).toBeOnTheScreen();
  expect(controls.getByText('Loading stock history…')).toBeOnTheScreen();
  expect(screen.queryByText('No recorded stock movements.')).toBeNull();
  await act(async () =>
    rejectFirst(
      Response.json({ error: { code: 'internal_error', message: 'Failure' } }, { status: 500 })
    )
  );
  expect(await controls.findByText('Could not load stock history.')).toBeOnTheScreen();
  expect(screen.queryByText('No recorded stock movements.')).toBeNull();
  serveHistory = async (url) =>
    Response.json(
      url.searchParams.has('cursor') ? page : { ...page, nextCursor: 'server-cursor_1' }
    );
  await fireEvent.press(controls.getByRole('button', { name: 'Try again' }));
  expect(await controls.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(controls.getByRole('button', { name: 'Refresh history' })).toBeOnTheScreen();
  await fireEvent.press(controls.getByRole('button', { name: 'Load more movements' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load more movements' })).toBeNull()
  );
  expect(screen.getByLabelText('Stock movements')).toBe(list);
  await fireEvent.press(controls.getByRole('button', { name: 'Back to inventory' }));
  expect(await screen.findByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
});

it('immediately hides cached optional fields when a refresh narrows the first page and the later page fails', async () => {
  const landscape = { width: 667, height: 375, scale: 1, fontScale: 1 };
  Dimensions.set({ window: landscape, screen: landscape });
  serveHistory = async (url) =>
    Response.json(
      url.searchParams.has('cursor') ? page : { ...page, nextCursor: 'server-cursor_1' }
    );
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more movements' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(2));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Load more movements' })).toBeNull()
  );
  let failLater!: (response: Response) => void;
  serveHistory = async (url) =>
    url.searchParams.has('cursor')
      ? new Promise<Response>((resolve) => {
          failLater = resolve;
        })
      : Response.json({ ...hiddenPage, nextCursor: 'server-cursor_1' });
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh history' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(4));
  // First page has been observed, but the second page is still in flight.
  await waitFor(() => expect(screen.queryByText('Order: ORD-000001')).toBeNull());
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  await act(async () =>
    failLater(
      Response.json({ error: { code: 'internal_error', message: 'Failure' } }, { status: 500 })
    )
  );
  expect(
    await within(screen.getByLabelText('Stock movements')).findByText(
      'Could not refresh history. Showing last loaded movements.'
    )
  ).toBeOnTheScreen();
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();

  // An all-permitted response from another filter/view in this visit does not widen the observed policy.
  serveHistory = async () => Response.json(page);
  await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
});

it('does not narrow a new authorization visit when an old history response arrives late', async () => {
  let resolveOld!: (response: Response) => void;
  serveHistory = async () =>
    new Promise<Response>((resolve) => {
      resolveOld = resolve;
    });
  const rendered = await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  mockWorkspace = { id: OTHER_WORKSPACE, permissions: ALL_PERMISSIONS };
  await rendered.rerender(<InventoryRoute />);
  serveHistory = async () => Response.json(page);
  await fireEvent.press(await screen.findByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  await act(async () => resolveOld(Response.json(hiddenPage)));
  expect(screen.getByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen();
});

it('does not widen the route permission set even if a page declares optional access', async () => {
  mockWorkspace = { id: WORKSPACE, permissions: ['products.read'] };
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  expect(screen.queryByText('Recorded by: TEST-ONLY actor')).toBeNull();
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
});

it('locks the whole route on history denial, clears cached rows, and only opens a new authorized scope', async () => {
  serveHistory = async (url) =>
    url.searchParams.has('cursor')
      ? Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
      : Response.json({ ...page, nextCursor: 'server-cursor_1' });
  const view = await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Note: TEST-ONLY note')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more movements' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to inventory in this workspace.'
  );
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Back to inventory' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'View all stock history' })).toBeNull();
  const count = fetchMock.mock.calls.length;
  await view.rerender(<InventoryRoute />);
  expect(fetchMock).toHaveBeenCalledTimes(count);
  mockWorkspace = { id: OTHER_WORKSPACE, permissions: ALL_PERMISSIONS };
  serveStock = async () =>
    Response.json({
      items: [{ ...variant, id: OTHER_VARIANT, productName: 'TEST-ONLY other workspace' }],
      cursor: null,
    });
  await view.rerender(<InventoryRoute />);
  expect(await screen.findByText('TEST-ONLY other workspace')).toBeOnTheScreen();
  expect(new URL(String(stockCalls().at(-1)![0])).pathname).toContain(OTHER_WORKSPACE);
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
});

it('locks history entry point when stock itself denies access', async () => {
  serveStock = async () =>
    Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to inventory in this workspace.'
  );
  expect(screen.queryByRole('button', { name: 'View all stock history' })).toBeNull();
  expect(historyCalls()).toHaveLength(0);
});

it('aborts an old history request and ignores its late result after switching workspace', async () => {
  let resolvePage!: (response: Response) => void;
  serveHistory = async () =>
    new Promise<Response>((resolve) => {
      resolvePage = resolve;
    });
  const view = await render(<InventoryRoute />, { wrapper: Wrapper });
  await openVariantHistory();
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  const signal = historyCalls()[0]?.[1]?.signal;
  mockWorkspace = { id: OTHER_WORKSPACE, permissions: ALL_PERMISSIONS };
  serveStock = async () => Response.json({ items: [], cursor: null });
  await view.rerender(<InventoryRoute />);
  expect(await screen.findByText('No active variants')).toBeOnTheScreen();
  expect(signal?.aborted).toBe(true);
  await act(async () => resolvePage(Response.json(page)));
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  expect(screen.queryByRole('header', { name: 'Stock history' })).toBeNull();
});

it('refuses a mismatched filtered response and supports a deliberate retry', async () => {
  serveHistory = async () =>
    Response.json({ ...page, items: [{ ...row, variant: { ...row.variant, id: OTHER_VARIANT } }] });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openVariantHistory();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load stock history.');
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  expect(historyCalls()).toHaveLength(1);
  serveHistory = async () => Response.json({ ...page, items: [] });
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('No recorded stock movements.')).toBeOnTheScreen();
  expect(historyCalls()).toHaveLength(2);
});

it('reads neither endpoint without the required current scope', async () => {
  mockWorkspace = { id: WORKSPACE, permissions: [] };
  const view = await render(<InventoryRoute />, { wrapper: Wrapper });
  expect(screen.getByRole('alert')).toHaveTextContent(
    'You do not have access to inventory in this workspace.'
  );
  mockWorkspace = { id: WORKSPACE, permissions: ALL_PERMISSIONS };
  mockSession = undefined;
  await view.rerender(<InventoryRoute />);
  expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('does not claim an empty history when an empty loaded page has a remaining cursor', async () => {
  serveHistory = async (url) =>
    Response.json(
      url.searchParams.has('cursor')
        ? hiddenPage
        : { ...hiddenPage, items: [], nextCursor: 'server-cursor_2' }
    );
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('No movements in loaded pages.')).toBeOnTheScreen();
  expect(screen.queryByText('No recorded stock movements.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more movements' }));
  expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
});

it.each([401, 403, 404])(
  'latches actual late HTTP %s from stock after opening history in the same visit',
  async (status) => {
    let resolveStock!: (response: Response) => void;
    serveStock = async () =>
      new Promise<Response>((resolve) => {
        resolveStock = resolve;
      });
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(stockCalls()).toHaveLength(1));
    const signal = stockCalls()[0]?.[1]?.signal;
    await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
    expect(await screen.findByText('Note: TEST-ONLY note')).toBeOnTheScreen();
    expect(signal?.aborted).toBe(true);
    await act(async () =>
      resolveStock(Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status }))
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to inventory' })).toBeNull();
  }
);

it.each([401, 403, 404])(
  'latches actual late HTTP %s from history after returning to stock',
  async (status) => {
    let resolveHistory!: (response: Response) => void;
    serveHistory = async () =>
      new Promise<Response>((resolve) => {
        resolveHistory = resolve;
      });
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
    await waitFor(() => expect(historyCalls()).toHaveLength(1));
    const signal = historyCalls()[0]?.[1]?.signal;
    await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
    await screen.findByText('TEST-ONLY shirt');
    expect(signal?.aborted).toBe(true);
    await act(async () =>
      resolveHistory(Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status }))
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(screen.queryByText('TEST-ONLY shirt')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View all stock history' })).toBeNull();
  }
);

it('ignores an actual late refusal belonging to a previous session', async () => {
  let resolveHistory!: (response: Response) => void;
  serveHistory = async () =>
    new Promise<Response>((resolve) => {
      resolveHistory = resolve;
    });
  const view = await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  mockSession = 'TEST-ONLY different session';
  await view.rerender(<InventoryRoute />);
  await screen.findByText('TEST-ONLY shirt');
  await act(async () =>
    resolveHistory(
      Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
    )
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('TEST-ONLY shirt')).toBeOnTheScreen();
});

it('does not latch an ordinary aborted history read after returning to stock', async () => {
  let rejectHistory!: (error: Error) => void;
  serveHistory = async () =>
    new Promise<Response>((_resolve, reject) => {
      rejectHistory = reject;
    });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
  await screen.findByText('TEST-ONLY shirt');
  await act(async () => rejectHistory(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('TEST-ONLY shirt')).toBeOnTheScreen();
});

it.each(['pending', 'error'])(
  'withdraws private history while retained session data is %s and recovers only when ready',
  async (kind) => {
    const view = await render(<InventoryRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
    await screen.findByText('Note: TEST-ONLY note');
    if (kind === 'pending') mockPending = true;
    else mockSessionError = new Error('temporary refresh failure');
    const calls = fetchMock.mock.calls.length;
    await view.rerender(<InventoryRoute />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to inventory' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    mockPending = false;
    mockSessionError = undefined;
    await view.rerender(<InventoryRoute />);
    expect(await screen.findByText('TEST-ONLY shirt')).toBeOnTheScreen();
    expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  }
);

it('latches a real late stock refusal after applying a new search in the same visit', async () => {
  let resolveStock!: (response: Response) => void;
  serveStock = async (url) =>
    url.searchParams.has('q')
      ? Response.json({ items: [variant], cursor: null })
      : new Promise<Response>((resolve) => {
          resolveStock = resolve;
        });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(stockCalls()).toHaveLength(1));
  const signal = stockCalls()[0]?.[1]?.signal;
  await fireEvent.changeText(screen.getByLabelText('Search variants or SKU'), 'new');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await screen.findByText('TEST-ONLY shirt');
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    resolveStock(
      Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
    )
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have access to inventory in this workspace.'
  );
  expect(screen.queryByText('TEST-ONLY shirt')).toBeNull();
  expect(screen.queryByRole('button', { name: 'View all stock history' })).toBeNull();
});

it.each(['before', 'during'])(
  'preserves history denial %s temporary same-identity auth readiness outage',
  async (when) => {
    let resolveRead!: (response: Response) => void;
    serveHistory = async () =>
      new Promise<Response>((resolve) => {
        resolveRead = resolve;
      });
    const view = await render(<InventoryRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
    await waitFor(() => expect(historyCalls()).toHaveLength(1));
    const deniedResponse = () =>
      Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 });
    if (when === 'before') {
      await act(async () => resolveRead(deniedResponse()));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have access to inventory in this workspace.'
      );
    }
    mockPending = true;
    const calls = fetchMock.mock.calls.length;
    await view.rerender(<InventoryRoute />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.queryByRole('header', { name: 'Stock history' })).toBeNull();
    if (when === 'during') {
      expect(historyCalls()[0]?.[1]?.signal?.aborted).toBe(true);
      await act(async () => resolveRead(deniedResponse()));
    }
    mockPending = false;
    mockSessionError = new Error('temporary refresh outage');
    await view.rerender(<InventoryRoute />);
    expect(screen.getByText('Loading inventory…')).toBeOnTheScreen();
    mockSessionError = undefined;
    await view.rerender(<InventoryRoute />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have access to inventory in this workspace.'
    );
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    mockSession = 'TEST-ONLY fresh session';
    await view.rerender(<InventoryRoute />);
    expect(await screen.findByText('TEST-ONLY shirt')).toBeOnTheScreen();
  }
);
