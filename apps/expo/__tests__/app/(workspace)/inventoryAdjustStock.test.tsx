import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform } from 'react-native';

import InventoryRoute from '@/app/(workspace)/inventory';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import {
  createStockAdjustmentMarkerKey,
  stockAdjustmentUncertainty,
} from '@/inventory/stockAdjustmentSubmission/uncertainty';
import { resetRouterMock } from '../../utils/customerRouterMock';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { resetUncertaintyDouble } from '../../utils/stockAdjustmentUncertaintyDouble';

jest.mock('@/inventory/stockAdjustmentSubmission/uncertainty', () =>
  jest.requireActual('../../utils/stockAdjustmentUncertaintyDouble').uncertaintyModuleDouble()
);

jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
const mockNativeReadProof = { getSnapshot: () => 1, subscribe: () => () => undefined };
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeReadProof,
}));
const mockButtons: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress: () => unknown }) => {
      (mockButtons[props.label] ??= []).push(props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '99999999-9999-4999-8999-999999999999';
const PRODUCT = '33333333-3333-4333-8333-333333333333';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const MOVEMENT = '66666666-6666-4666-8666-666666666666';
const PERMISSIONS: Permission[] = ['products.read', 'products.write'];
let mockWorkspace: { id: string; permissions: Permission[] } | undefined;
let mockUser: string;
let mockSession: string;
let mockRefetching: boolean;
let platformReplacement: {
  replaceValue: (value: typeof Platform.OS) => unknown;
  restore: () => void;
};
let mockSessionUserId: string | undefined;

// The route test bypasses the Expo navigator and its safe-area provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
// The route ships with the mount hard-false; these tests opt in to exercise the staged flow.
jest.mock('@/inventory/constants', () => ({
  ...jest.requireActual('@/inventory/constants'),
  STOCK_ADJUSTMENT_MOUNT_ENABLED: true,
}));
// The canonical selection proof the capability reader requires; the test commits it for the actor and client in use.
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
const mockSessionListeners = new Set<() => void>();
/** The live session as the auth client reports it, for both the hook snapshot and the imperative session atom. */
function mockSessionSnapshot() {
  return {
    isPending: false,
    isRefetching: mockRefetching,
    error: undefined,
    data: { user: { id: mockUser }, session: { id: mockSession, userId: mockSessionUserId } },
  };
}
let root = createRootSessionProofFixture(mockSessionSnapshot);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSessionSnapshot(),
    $store: {
      atoms: {
        session: {
          get: () => mockSessionSnapshot(),
          listen: (listener: () => void) => {
            mockSessionListeners.add(listener);
            return () => mockSessionListeners.delete(listener);
          },
        },
      },
    },
  },
}));

type Variant = {
  id: string;
  productId: string;
  productName: string;
  label: string;
  sku: string;
  currency: string;
  salePriceMinor: number;
  taxBasisPoints: number;
  onHand: number;
  reserved: number;
  available: number;
  version: number;
};
const baseVariant: Variant = {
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

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
let transport: ReturnType<typeof createApiClient>;
let queryClient: QueryClient;
let currentVariant: Variant;
let extraVariants: Variant[];
let serveCapabilities: () => Promise<Response>;
let serveAdjust: (init?: RequestInit) => Promise<Response>;
const callsTo = (suffix: string) =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith(suffix));
const stockCalls = () => callsTo('/products/variants');
const adjustCalls = () => callsTo('/stock-adjustments');
const capabilityCalls = () => callsTo('/write-capabilities');
const historyCalls = () => callsTo('/inventory/stock-movements');

function capabilities(canAdjustStock: boolean, overrides: Record<string, unknown> = {}) {
  return Response.json({
    workspaceId: WORKSPACE,
    memberId: MEMBER,
    currency: 'INR',
    permissions: PERMISSIONS,
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock,
    ...overrides,
  });
}

/** Commits the selection receipt for the current actor, client and workspace, as the provider does on every sign-in change. */
function commitSelection() {
  mockSelection.commit(WORKSPACE, [...(mockWorkspace?.permissions ?? [])].sort().join(','), {
    userId: mockUser,
    sessionId: mockSession,
    client: transport,
  });
}
/** Reports the browser as online or offline without firing an event, as a retained callback could observe. */
function setBrowserOnline(online: boolean) {
  Object.defineProperty(globalThis.navigator, 'onLine', { value: online, configurable: true });
}

function failure(status: number, code: string) {
  return Response.json({ error: { code, message: 'TEST-ONLY failure' } }, { status });
}

/** A synthetic server response derived from the request body; the stock figures are test inputs, not computed balances. */
function adjusted(
  init: RequestInit | undefined,
  stock = { onHand: 12, reserved: 4, available: 8 }
) {
  const body = JSON.parse(String(init?.body)) as { quantity: number; reason: string };
  return {
    adjustment: {
      id: MOVEMENT,
      variantId: VARIANT,
      quantity: body.quantity,
      reason: body.reason,
      createdAt: '2026-12-30T10:00:00.000Z',
    },
    variant: {
      id: VARIANT,
      productId: PRODUCT,
      sku: 'TEST-SKU',
      label: 'TEST-ONLY Blue',
      status: 'active',
      stock,
      version: 2,
      updatedAt: '2026-12-30T10:00:00.000Z',
    },
  };
}

function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    return queryClient;
  });
  useEffect(() => () => client.clear(), [client]);
  useLayoutEffect(() => root.notify());
  const Root = root.Wrapper;
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>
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
  for (const key of Object.keys(mockButtons)) delete mockButtons[key];
  root = createRootSessionProofFixture(mockSessionSnapshot);
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  resetUncertaintyDouble(stockAdjustmentUncertainty);
  extraVariants = [];
  const wide = { width: 1280, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: wide, screen: wide });
  mockWorkspace = { id: WORKSPACE, permissions: PERMISSIONS };
  mockUser = 'TEST-ONLY user';
  mockSession = 'TEST-ONLY session';
  mockRefetching = false;
  mockSessionUserId = mockUser;
  currentVariant = baseVariant;
  serveCapabilities = async () => capabilities(true);
  serveAdjust = async (init) => Response.json(adjusted(init), { status: 201 });
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/products/variants'))
      return Response.json({ items: [currentVariant, ...extraVariants], cursor: null });
    if (url.pathname.endsWith('/write-capabilities')) return serveCapabilities();
    if (url.pathname.endsWith('/stock-adjustments')) return serveAdjust(init);
    if (url.pathname.endsWith('/inventory/stock-movements'))
      return Response.json({
        items: [],
        access: { order: true, actor: true, note: true },
        nextCursor: null,
      });
    throw new Error('Unexpected test request');
  });
  transport = createApiClient('http://api.test', { fetch: fetchMock });
  // The staged host exists only on web with a known, current browser connection.
  platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
  setBrowserOnline(true);
  onlineManager.setOnline(true);
  mockSelection = createWorkspaceSelectionProof();
  commitSelection();
});
afterEach(() => {
  mockSessionListeners.clear();
  onlineManager.setOnline(true);
  Reflect.deleteProperty(globalThis.navigator, 'onLine');
});
afterAll(() => {
  Dimensions.set({ window: windowBefore, screen: screenBefore });
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});

const detailAdjustButton = () => screen.getByRole('button', { name: 'Adjust stock' });
/** The modal has a header close control and a footer Close action; the footer one renders last. */
const closeButton = () => screen.getAllByRole('button', { name: 'Close' }).at(-1)!;
const dialogSubmit = () => screen.getAllByRole('button', { name: 'Adjust stock' }).at(-1)!;

async function selectVariant() {
  await fireEvent.press(await screen.findByRole('button', { name: /TEST-ONLY Blue\. On hand/ }));
}

/** Presses a freshly mounted row until its detail appears; a row press during the first settling render is ignored. */
async function openAdjustmentOnceListSettles(rowName: RegExp) {
  await waitFor(async () => {
    await fireEvent.press(await screen.findByRole('button', { name: rowName }));
    expect(screen.getByRole('button', { name: 'Adjust stock' })).toBeOnTheScreen();
  });
  await fireEvent.press(screen.getByRole('button', { name: 'Adjust stock' }));
}

async function openAdjustment() {
  await selectVariant();
  await fireEvent.press(await detailAdjustButton());
}

async function typeDraft(quantity = '3', reason = 'Recount after shelf check') {
  await fireEvent.changeText(await screen.findByTestId('stockAdjustmentQuantityInput'), quantity);
  await fireEvent.changeText(screen.getByTestId('stockAdjustmentReasonInput'), reason);
}

describe('Inventory route adjust stock', () => {
  it('offers the action to a writer but reads a fresh proof and sends nothing while the server gate is off', async () => {
    serveCapabilities = async () => capabilities(false);
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    expect(
      await screen.findByText('Stock adjustment is not enabled for this workspace.')
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(capabilityCalls()).toHaveLength(1);
    expect(capabilityCalls()[0]![1]).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(new URL(String(capabilityCalls()[0]![0])).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/write-capabilities`
    );
    expect(adjustCalls()).toHaveLength(0);
    await fireEvent.press(closeButton());
    await waitFor(() => expect(screen.queryByText(/not enabled for this workspace/)).toBeNull());
    expect(adjustCalls()).toHaveLength(0);
  });

  it('does not offer the action without products.write and never reads capabilities', async () => {
    mockWorkspace = { id: WORKSPACE, permissions: ['products.read'] };
    commitSelection();
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await selectVariant();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(capabilityCalls()).toHaveLength(0);
  });

  it('sends one idempotent signed delta, confirms from the real response, and refreshes stock and history', async () => {
    const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    expect(screen.getByText(/records a permanent stock movement/)).toBeOnTheScreen();
    expect(screen.queryByText(/Draft only/)).toBeNull();
    expect(adjustCalls()).toHaveLength(0);
    const stockReadsBefore = stockCalls().length;
    serveAdjust = async (init) => {
      currentVariant = { ...baseVariant, onHand: 12, available: 8, version: 2 };
      return Response.json(adjusted(init), { status: 201 });
    };
    await fireEvent.press(dialogSubmit());
    expect(await screen.findByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(1);
    const [url, init] = adjustCalls()[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/products/variants/${VARIANT}/stock-adjustments`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({
      quantity: 3,
      reason: 'Recount after shelf check',
    });
    const key = new Headers(init?.headers).get('Idempotency-Key');
    expect(key).toMatch(/^[\x21-\x7E]{1,128}$/);
    const roots = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
    expect(roots).toEqual(expect.arrayContaining(['stock-workspace', 'inventory-history']));
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(stockReadsBefore));
    // The dialog keeps the confirmed state while the list behind it shows the refreshed server figures.
    expect(screen.getByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(await screen.findByLabelText('On hand: 12')).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(1);
    const readsAtConfirmation = stockCalls().length;
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByText('Stock adjustment confirmed.')).toBeNull());
    expect(stockCalls()).toHaveLength(readsAtConfirmation);
    await waitFor(() => expect(screen.queryByText('Stock adjustment confirmed.')).toBeNull());
    invalidate.mockRestore();
  });

  it('reports a server stock conflict as terminal for the opening and re-reads stock on close', async () => {
    serveAdjust = async () => failure(409, 'stock_conflict');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft('-2', 'Damaged goods');
    await fireEvent.press(dialogSubmit());
    expect(await screen.findByText(/could not apply this adjustment/)).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    const readsBefore = stockCalls().length;
    await fireEvent.press(closeButton());
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(readsBefore));
    expect(adjustCalls()).toHaveLength(1);
  });

  it('treats a write refusal as terminal for that opening and needs a fresh proof to reopen', async () => {
    serveAdjust = async () => failure(403, 'forbidden');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    expect(await screen.findByText(/unavailable for this session/)).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(adjustCalls()).toHaveLength(1);
    expect(capabilityCalls()).toHaveLength(2);
    await fireEvent.press(closeButton());
    await waitFor(() => expect(screen.queryByText(/unavailable for this session/)).toBeNull());
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(1));
    await fireEvent.press(await screen.findByRole('button', { name: 'Adjust stock' }));
    await screen.findByTestId('stockAdjustmentQuantityInput');
    expect(capabilityCalls()).toHaveLength(3);
    expect(adjustCalls()).toHaveLength(1);
  });

  it('resends the identical key and body only from the explicit retry after an unknown outcome', async () => {
    let attempts = 0;
    serveAdjust = async (init) =>
      ++attempts === 1
        ? failure(500, 'internal_error')
        : Response.json(adjusted(init), { status: 200 });
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    expect(
      await screen.findByText(/could not confirm whether the adjustment saved/i)
    ).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Retry same adjustment' }));
    expect(await screen.findByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(2);
    const [first, second] = adjustCalls();
    expect(second![1]!.body).toBe(first![1]!.body);
    expect(new Headers(second![1]!.headers).get('Idempotency-Key')).toBe(
      new Headers(first![1]!.headers).get('Idempotency-Key')
    );
  });

  it('keeps writes blocked for the visit when an unknown outcome is closed without resolution', async () => {
    serveAdjust = async () => failure(500, 'internal_error');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    await screen.findByText(/could not confirm whether the adjustment saved/i);
    await fireEvent.press(closeButton());
    await waitFor(() => expect(screen.queryByText(/could not confirm/i)).toBeNull());
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(1));
    await fireEvent.press(await screen.findByRole('button', { name: 'Adjust stock' }));
    expect(
      await screen.findByText(/earlier adjustment of this variant may have saved/i)
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(adjustCalls()).toHaveLength(1);
  });

  it('latches the whole private inventory visit when the capability read itself is refused', async () => {
    serveCapabilities = async () => failure(403, 'forbidden');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    expect(
      await screen.findByText('You do not have access to inventory in this workspace.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'View all stock history' })).toBeNull();
    expect(adjustCalls()).toHaveLength(0);
  });

  it('does not offer a form when the capability read fails without a refusal', async () => {
    serveCapabilities = async () => failure(500, 'internal_error');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    expect(await screen.findByText(/Could not verify that you can adjust stock/)).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(adjustCalls()).toHaveLength(0);
  });

  it('disables a stale draft when the same stock version is read back with different figures', async () => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    expect(dialogSubmit()).toBeEnabled();
    currentVariant = { ...baseVariant, onHand: 20, available: 16 };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['stock-workspace'] });
    });
    expect(
      await screen.findByText('Current stock or permission to adjust is unavailable.')
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(adjustCalls()).toHaveLength(0);
  });

  it('closes the narrow bottom sheet before it opens the full-screen dialog', async () => {
    const narrow = { width: 375, height: 700, scale: 1, fontScale: 1 };
    Dimensions.set({ window: narrow, screen: narrow });
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await selectVariant();
    expect(await screen.findByText('Variant stock details')).toBeOnTheScreen();
    await fireEvent.press(await detailAdjustButton());
    await screen.findByTestId('stockAdjustmentQuantityInput');
    expect(screen.queryByText('Variant stock details')).toBeNull();
    await fireEvent.press(closeButton());
    expect(await screen.findByText('Variant stock details')).toBeOnTheScreen();
  });
  it('requires a fresh capability read and a fresh stock read, in that order, immediately before the write', async () => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    const before = fetchMock.mock.calls.length;
    await fireEvent.press(dialogSubmit());
    await screen.findByText('Stock adjustment confirmed.');
    const sequence = fetchMock.mock.calls.slice(before).map(([url]) => {
      const { pathname } = new URL(String(url));
      return pathname.endsWith('/write-capabilities')
        ? 'capability'
        : pathname.endsWith('/products/variants')
          ? 'stock'
          : 'write';
    });
    expect(sequence.slice(0, 3)).toEqual(['capability', 'stock', 'write']);
    expect(adjustCalls()).toHaveLength(1);
  });

  it('keeps the dialog and draft mounted while a slow fresh capability read is in flight, then sends once', async () => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    let release!: () => void;
    serveCapabilities = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(capabilities(true));
      });
    await fireEvent.press(dialogSubmit());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(adjustCalls()).toHaveLength(0);
    await act(async () => release());
    expect(await screen.findByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(1);
  });

  it('keeps the retry attempt alive while a slow fresh capability read is in flight, then replays the same key', async () => {
    let attempts = 0;
    serveAdjust = async (init) =>
      ++attempts === 1
        ? failure(500, 'internal_error')
        : Response.json(adjusted(init), { status: 200 });
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    await screen.findByText(/could not confirm whether the adjustment saved/i);
    let release!: () => void;
    serveCapabilities = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(capabilities(true));
      });
    await fireEvent.press(screen.getByRole('button', { name: 'Retry same adjustment' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(adjustCalls()).toHaveLength(1);
    await act(async () => release());
    expect(await screen.findByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(2);
    const [first, second] = adjustCalls();
    expect(new Headers(second![1]!.headers).get('Idempotency-Key')).toBe(
      new Headers(first![1]!.headers).get('Idempotency-Key')
    );
  });

  it.each([
    ['the gate turns off', () => capabilities(false)],
    [
      'the member changes',
      () => capabilities(true, { memberId: '88888888-8888-4888-8888-888888888888' }),
    ],
    ['the currency changes', () => capabilities(true, { currency: 'USD' })],
    [
      'the permissions change',
      () => capabilities(true, { permissions: ['products.read', 'products.write', 'orders.read'] }),
    ],
  ])('sends nothing when the fresh capability proof differs because %s', async (_name, next) => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    const reads = capabilityCalls().length;
    serveCapabilities = async () => next();
    await fireEvent.press(dialogSubmit());
    // A changed proof either fails the pre-send check or makes the dialog ineligible; both refuse the write.
    expect(
      await screen.findByText(/nothing was sent|permission to adjust is unavailable/)
    ).toBeOnTheScreen();
    expect(capabilityCalls().length).toBeGreaterThan(reads);
    expect(adjustCalls()).toHaveLength(0);
    expect(
      stockAdjustmentUncertainty.has(
        createStockAdjustmentMarkerKey({
          userId: mockUser,
          workspaceId: WORKSPACE,
          variantId: VARIANT,
        })
      )
    ).toBe(false);
  });

  it.each([
    [
      'the server stock changed',
      () =>
        Response.json({
          items: [{ ...baseVariant, onHand: 10, available: 6, version: 2 }],
          cursor: null,
        }),
    ],
    ['the stock re-read fails', () => failure(500, 'internal_error')],
  ])('sends nothing when %s before the write', async (_name, next) => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    fetchMock.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/write-capabilities')) return capabilities(true);
      if (pathname.endsWith('/products/variants')) return next();
      throw new Error('Unexpected test request');
    });
    await fireEvent.press(dialogSubmit());
    await waitFor(() => expect(adjustCalls()).toHaveLength(0));
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(1));
    expect(adjustCalls()).toHaveLength(0);
  });

  it('proves again before the explicit retry, and sends no retry when the stock snapshot has changed', async () => {
    serveAdjust = async () => failure(500, 'internal_error');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    await screen.findByText(/could not confirm whether the adjustment saved/i);
    const capabilityReads = capabilityCalls().length;
    currentVariant = { ...baseVariant, onHand: 12, available: 8, version: 2 };
    await fireEvent.press(screen.getByRole('button', { name: 'Retry same adjustment' }));
    await waitFor(() => expect(capabilityCalls().length).toBeGreaterThan(capabilityReads));
    expect(
      await screen.findByText(/earlier adjustment of this variant may have saved/i)
    ).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(1);
  });
});

describe('Inventory route session coherence', () => {
  it('shows no stock, reads nothing and offers no action while the session is refreshing', async () => {
    mockRefetching = true;
    const view = await render(<InventoryRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
    expect(stockCalls()).toHaveLength(0);
    mockRefetching = false;
    await view.rerender(<InventoryRoute />);
    expect(
      await screen.findByRole('button', { name: /TEST-ONLY Blue\. On hand/ })
    ).toBeOnTheScreen();
  });

  it('treats a session that belongs to another user as not ready', async () => {
    mockSessionUserId = 'another user';
    await render(<InventoryRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
    expect(stockCalls()).toHaveLength(0);
  });
});

describe('Inventory route unresolved adjustment across replacement', () => {
  const marker = (userId = 'TEST-ONLY user', variantId = VARIANT) =>
    createStockAdjustmentMarkerKey({ userId, workspaceId: WORKSPACE, variantId });

  async function leaveUnknownAndClose() {
    serveAdjust = async () => failure(500, 'internal_error');
    const view = await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    await screen.findByText(/could not confirm whether the adjustment saved/i);
    await fireEvent.press(closeButton());
    await waitFor(() => expect(screen.queryByText(/could not confirm/i)).toBeNull());
    expect(stockAdjustmentUncertainty.has(marker())).toBe(true);
    return view;
  }

  async function expectBlockedReopen() {
    await waitFor(() => expect(stockCalls().length).toBeGreaterThan(0));
    await openAdjustmentOnceListSettles(/TEST-ONLY Blue\. On hand/);
    expect(
      await screen.findByText(/earlier adjustment of this variant may have saved/i)
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(adjustCalls()).toHaveLength(1);
  }

  it('stays blocked after the route is left and opened again', async () => {
    const view = await leaveUnknownAndClose();
    await view.rerender(<InventoryRoute key="opened-again" />);
    await expectBlockedReopen();
  });

  it('stays blocked after the same user session is replaced', async () => {
    const view = await leaveUnknownAndClose();
    mockSession = 'TEST-ONLY replacement session';
    await act(async () => commitSelection());
    await view.rerender(<InventoryRoute />);
    await expectBlockedReopen();
  });

  it('stays blocked after the API client is replaced', async () => {
    const view = await leaveUnknownAndClose();
    transport = createApiClient('http://api.test', { fetch: fetchMock });
    await act(async () => commitSelection());
    await view.rerender(<InventoryRoute />);
    await expectBlockedReopen();
  });

  it('opens the read-only ledger of the blocked variant without sending, and stays blocked after', async () => {
    const view = await leaveUnknownAndClose();
    await view.rerender(<InventoryRoute key="opened-again" />);
    await expectBlockedReopen();
    await fireEvent.press(screen.getByRole('button', { name: 'View movement history' }));
    await waitFor(() => expect(historyCalls()).toHaveLength(1));
    expect(Object.fromEntries(new URL(String(historyCalls()[0]![0])).searchParams)).toMatchObject({
      variantId: VARIANT,
    });
    expect(historyCalls()[0]![1]).toMatchObject({ method: 'GET' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Back to inventory' }));
    await expectBlockedReopen();
    expect(adjustCalls()).toHaveLength(1);
    expect(stockAdjustmentUncertainty.has(marker())).toBe(true);
  });

  it('blocks only that account, workspace and variant', async () => {
    const view = await leaveUnknownAndClose();
    extraVariants = [
      {
        ...baseVariant,
        id: '55555555-5555-4555-8555-555555555555',
        label: 'TEST-ONLY Red',
        sku: 'TEST-RED',
      },
    ];
    await view.rerender(<InventoryRoute key="opened-again" />);
    await openAdjustmentOnceListSettles(/TEST-ONLY Red\. On hand/);
    expect(await screen.findByTestId('stockAdjustmentQuantityInput')).toBeOnTheScreen();
    expect(screen.queryByText(/earlier adjustment of this variant may have saved/i)).toBeNull();
    expect(stockAdjustmentUncertainty.has(marker('another account'))).toBe(false);
  });
});

describe('Inventory route staged host and immediate pre-dispatch proof', () => {
  it('offers no adjustment on native even with the staged flag on, and reads no capability', async () => {
    platformReplacement.replaceValue('ios');
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await selectVariant();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(capabilityCalls()).toHaveLength(0);
    expect(adjustCalls()).toHaveLength(0);
  });

  it('offers a form only after a known browser connection and the canonical selection receipt exist', async () => {
    setBrowserOnline(false);
    await render(<InventoryRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(stockCalls()).toHaveLength(0);
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(capabilityCalls()).toHaveLength(0);
    expect(adjustCalls()).toHaveLength(0);
  });

  it.each([
    [
      'the browser goes offline',
      async () => {
        setBrowserOnline(false);
      },
    ],
    [
      'the session is replaced',
      async () => {
        mockSession = 'TEST-ONLY replacement session';
      },
    ],
    [
      'the selection receipt is retired',
      async () => {
        await act(async () => mockSelection.retire());
      },
    ],
  ])('sends nothing when %s after the seller reviewed the draft', async (_name, change) => {
    const view = await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    const retainedSubmit = mockButtons['Adjust stock']?.at(-1);
    expect(retainedSubmit).toBeDefined();
    await change();
    await act(async () => {
      retainedSubmit!();
    });
    await view.rerender(<InventoryRoute />);
    expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
    expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
    expect(screen.queryByText('TEST-ONLY shirt')).toBeNull();
    expect(adjustCalls()).toHaveLength(0);
    expect(
      stockAdjustmentUncertainty.has(
        createStockAdjustmentMarkerKey({
          userId: mockUser,
          workspaceId: WORKSPACE,
          variantId: VARIANT,
        })
      )
    ).toBe(false);
  });

  it.each([
    ['the browser goes offline', () => setBrowserOnline(false)],
    ['the session is replaced', () => void (mockSession = 'TEST-ONLY replacement session')],
    ['the selection receipt is retired', () => mockSelection.retire()],
  ])(
    'sends nothing when %s during the final stock re-read, after the fresh capability was proven',
    async (_name, change) => {
      const view = await render(<InventoryRoute />, { wrapper: Wrapper });
      await openAdjustment();
      await typeDraft();
      const served = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input, init) => {
        // The capability read already succeeded; the world changes only while the stock is re-read.
        if (new URL(String(input)).pathname.endsWith('/products/variants')) change();
        return served(input, init);
      });
      const reads = capabilityCalls().length;
      await act(async () => {
        await fireEvent.press(dialogSubmit());
      });
      await view.rerender(<InventoryRoute />);
      expect(await screen.findByText('Loading inventory…')).toBeOnTheScreen();
      expect(screen.queryByTestId('stockAdjustmentQuantityInput')).toBeNull();
      expect(screen.queryByText('TEST-ONLY shirt')).toBeNull();
      expect(capabilityCalls().length).toBeGreaterThan(reads);
      expect(adjustCalls()).toHaveLength(0);
    }
  );

  it('shows the server receipt and says a retry returned the movement already recorded', async () => {
    let attempts = 0;
    serveAdjust = async (init) => {
      attempts += 1;
      if (attempts === 1) return failure(500, 'internal_error');
      currentVariant = { ...baseVariant, onHand: 12, available: 8, version: 2 };
      return Response.json(adjusted(init), { status: 200 });
    };
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    await screen.findByText(/could not confirm whether the adjustment saved/i);
    await fireEvent.press(screen.getByRole('button', { name: 'Retry same adjustment' }));
    expect(await screen.findByText('Stock adjustment confirmed.')).toBeOnTheScreen();
    expect(
      screen.getByText(/Recorded movement \+3\. Current stock: 12 on hand, 8 available\./)
    ).toBeOnTheScreen();
    expect(screen.getByText(/nothing was applied twice/)).toBeOnTheScreen();
    expect(adjustCalls()).toHaveLength(2);
    const [first, second] = adjustCalls();
    expect(new Headers(second![1]?.headers).get('Idempotency-Key')).toBe(
      new Headers(first![1]?.headers).get('Idempotency-Key')
    );
    expect(second![1]?.body).toBe(first![1]?.body);
  });

  it('shows no replay note for a first-time recording', async () => {
    await render(<InventoryRoute />, { wrapper: Wrapper });
    await openAdjustment();
    await typeDraft();
    await fireEvent.press(dialogSubmit());
    expect(await screen.findByText(/Recorded movement \+3\./)).toBeOnTheScreen();
    expect(screen.queryByText(/nothing was applied twice/)).toBeNull();
  });
});
