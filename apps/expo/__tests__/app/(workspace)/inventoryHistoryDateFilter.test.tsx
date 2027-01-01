import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission, StockHistoryItem, StockHistoryResponse } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
// Records each render's onApply callback so a test can replay one saved from an earlier render.
type ApplyWindow = (window: { from?: string; to?: string }) => void;
const mockRenderedApply: ApplyWindow[] = [];
jest.mock('@/inventory/stockHistoryDateFilter', () => {
  const actual = jest.requireActual('@/inventory/stockHistoryDateFilter');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    StockHistoryDateFilter: (props: { onApply: ApplyWindow }) => {
      mockRenderedApply.push(props.onApply);
      return createElement(actual.StockHistoryDateFilter, props);
    },
  };
});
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
const page: StockHistoryResponse = {
  items: [row, adjustment],
  access: { order: true, actor: true, note: true },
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
  mockRenderedApply.length = 0;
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

async function openAllHistory() {
  await fireEvent.press(await screen.findByRole('button', { name: 'View all stock history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
}

async function applyDates(from: string, to: string) {
  await fireEvent.changeText(screen.getByLabelText('From date (UTC)'), from);
  await fireEvent.changeText(screen.getByLabelText('To date (UTC)'), to);
  await fireEvent.press(screen.getByRole('button', { name: 'Apply dates' }));
}

const lastParams = () =>
  Object.fromEntries(new URL(String(historyCalls().at(-1)![0])).searchParams);
const inDecember = { ...row, occurredAt: '2026-12-10T08:00:00.000Z' };
const laterAdjustment = { ...adjustment, occurredAt: '2026-12-09T08:00:00.000Z' };
const DECEMBER_PARAMS = {
  limit: '25',
  from: '2026-12-01T00:00:00.000Z',
  to: '2027-01-01T00:00:00.000Z',
};

it('applies an inclusive UTC date range as an exact from/to GET combined with a chosen variant', async () => {
  serveHistory = async () => Response.json({ ...page, items: [inDecember] });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await fireEvent.press(await screen.findByRole('button', { name: /TEST-ONLY Blue\. On hand/ }));
  await fireEvent.press(await screen.findByRole('button', { name: 'View history' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(lastParams()).toEqual({ limit: '25', variantId: VARIANT });
  expect(screen.getByText(/Dates are UTC calendar days/)).toBeOnTheScreen();
  await applyDates('2026-12-01', '2026-12-31');
  await waitFor(() => expect(historyCalls()).toHaveLength(2));
  expect(lastParams()).toEqual({ ...DECEMBER_PARAMS, variantId: VARIANT });
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.getByText('Movements for the selected variant.')).toBeOnTheScreen();
  expect(fetchMock.mock.calls.every(([, request]) => request?.method === 'GET')).toBe(true);
});

it('refuses malformed or reversed dates locally with no request and keeps the current rows', async () => {
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  await applyDates('2026-02-30', '');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Enter dates as YYYY-MM-DD, from year 0001 onward.'
  );
  await applyDates('2026-12-02', '2026-12-01');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The from date must not be after the to date.'
  );
  expect(historyCalls()).toHaveLength(1);
  expect(screen.getByText('Order: ORD-000001')).toBeOnTheScreen();
  await applyDates('2026-12-01', '2026-12-01');
  await waitFor(() => expect(historyCalls()).toHaveLength(2));
  expect(screen.queryByText('The from date must not be after the to date.')).toBeNull();
});

it('pages a filtered range with the server cursor and the same window, then drops cursor and rows on a new range', async () => {
  serveHistory = async (url) => {
    if (url.searchParams.has('cursor'))
      return Response.json({ ...page, items: [laterAdjustment], nextCursor: null });
    return Response.json({
      ...page,
      items: [inDecember],
      nextCursor: url.searchParams.has('from') ? 'server-cursor_2' : null,
    });
  };
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  await applyDates('2026-12-01', '2026-12-31');
  await fireEvent.press(await screen.findByRole('button', { name: 'Load more movements' }));
  await waitFor(() => expect(screen.getByText('Note: TEST-ONLY note')).toBeOnTheScreen());
  expect(lastParams()).toEqual({ ...DECEMBER_PARAMS, cursor: 'server-cursor_2' });
  await applyDates('2026-12-10', '');
  await waitFor(() => expect(lastParams().from).toBe('2026-12-10T00:00:00.000Z'));
  expect(lastParams()).toEqual({ limit: '25', from: '2026-12-10T00:00:00.000Z' });
  await waitFor(() => expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull());
});

it('clears the range back to an unfiltered read and shows a range-specific empty state', async () => {
  serveHistory = async (url) =>
    Response.json({ ...page, items: url.searchParams.has('from') ? [] : [inDecember] });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  await applyDates('2025-01-01', '2025-01-31');
  expect(
    await screen.findByText('No recorded stock movements in this date range.')
  ).toBeOnTheScreen();
  expect(screen.queryByText('No recorded stock movements.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Clear dates' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(lastParams()).toEqual({ limit: '25' });
  expect(screen.getByLabelText('From date (UTC)').props.value).toBe('');
});

it('refuses a page holding a movement outside the requested window and retries with the same window', async () => {
  serveHistory = async (url) =>
    Response.json({
      ...page,
      items: url.searchParams.has('from')
        ? [{ ...row, occurredAt: '2027-01-01T00:00:00.000Z' }]
        : [inDecember],
    });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  await applyDates('2026-12-01', '2026-12-31');
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load stock history.');
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
  serveHistory = async () => Response.json({ ...page, items: [inDecember] });
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(lastParams()).toEqual(DECEMBER_PARAMS);
});

it('aborts the superseded range request and ignores its late rows', async () => {
  const pending: { signal?: AbortSignal | null; resolve: (response: Response) => void }[] = [];
  serveHistory = async (url, init) => {
    if (!url.searchParams.has('from')) return Response.json({ ...page, items: [inDecember] });
    return new Promise<Response>((resolve) => pending.push({ signal: init?.signal, resolve }));
  };
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  await applyDates('2026-12-01', '2026-12-31');
  await waitFor(() => expect(pending).toHaveLength(1));
  await applyDates('2026-11-01', '2026-11-30');
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(pending[0]!.signal?.aborted).toBe(true);
  await act(async () => pending[0]!.resolve(Response.json({ ...page, items: [laterAdjustment] })));
  expect(screen.queryByText('Note: TEST-ONLY note')).toBeNull();
  await act(async () =>
    pending[1]!.resolve(
      Response.json({ ...page, items: [{ ...row, occurredAt: '2026-11-05T08:00:00.000Z' }] })
    )
  );
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
});

it.each([401, 403, 404])(
  'locks the whole inventory route when a ranged read is refused with %i',
  async (status) => {
    serveHistory = async (url) =>
      url.searchParams.has('from')
        ? Response.json({ error: { code: 'forbidden', message: 'No' } }, { status })
        : Response.json(page);
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAllHistory();
    await applyDates('2026-12-01', '');
    expect(
      await screen.findByText('You do not have access to inventory in this workspace.')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Order: ORD-000001')).toBeNull();
    expect(screen.queryByLabelText('From date (UTC)')).toBeNull();
  }
);

it('offers no stock adjustment from the history surface while the mount is disabled', async () => {
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes('stock-adjustments'))).toBe(
    false
  );
});

it('ignores an onApply callback saved from a previous render once a newer filter is applied', async () => {
  serveHistory = async () => Response.json({ ...page, items: [inDecember] });
  await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  const saved = mockRenderedApply.at(-1)!;
  const rendersBefore = mockRenderedApply.length;
  await applyDates('2026-12-01', '2026-12-31');
  await waitFor(() => expect(lastParams()).toEqual(DECEMBER_PARAMS));
  expect(await screen.findByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(mockRenderedApply.at(-1)).not.toBe(saved);
  expect(mockRenderedApply.length).toBeGreaterThan(rendersBefore);
  const calls = historyCalls().length;
  await act(async () => {
    saved({ from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' });
  });
  await act(async () => {
    saved({});
  });
  expect(historyCalls()).toHaveLength(calls);
  expect(lastParams()).toEqual(DECEMBER_PARAMS);
  expect(screen.getByText('Order: ORD-000001')).toBeOnTheScreen();
  expect(screen.queryByText('No recorded stock movements.')).toBeNull();
  expect(screen.queryByText('No recorded stock movements in this date range.')).toBeNull();
});

it('ignores an onApply callback saved from a retired scope and sends no private read for it', async () => {
  serveHistory = async () => Response.json({ ...page, items: [inDecember] });
  const view = await render(<InventoryRoute />, { wrapper: Wrapper });
  await openAllHistory();
  const saved = mockRenderedApply.at(-1)!;
  mockWorkspace = { id: OTHER_WORKSPACE, permissions: ALL_PERMISSIONS };
  serveStock = async () => Response.json({ items: [], cursor: null });
  await view.rerender(<InventoryRoute />);
  expect(await screen.findByText('No active variants')).toBeOnTheScreen();
  const calls = historyCalls().length;
  await act(async () => {
    saved({ from: '2026-12-01T00:00:00.000Z' });
  });
  await act(async () => {
    saved({});
  });
  expect(historyCalls()).toHaveLength(calls);
  expect(screen.queryByRole('header', { name: 'Stock history' })).toBeNull();
  expect(screen.queryByText('Order: ORD-000001')).toBeNull();
});
