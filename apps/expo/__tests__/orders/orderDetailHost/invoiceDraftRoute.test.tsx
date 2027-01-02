import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { invoiceDraftOrderSchema } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';
import type { PropsWithChildren } from 'react';

import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { installFakeBrowser } from '../../utils/fakeBrowser';
import { blurRoute, focusRoute, resetRouterMock } from '../../utils/customerRouterMock';
import {
  LISTED_ORDER_ID,
  MEMBER_ID,
  WORKSPACE_ID,
  capabilityFor,
  createdOrderBody,
} from '../../utils/ordersRouteHarness';

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn() },
  useLocalSearchParams: () => ({ orderId: mockOrderId }),
  ...jest.requireActual('../../utils/customerRouterMock').expoRouterModule,
}));

const USER = 'TEST-ONLY user';
const SESSION = 'TEST-ONLY session';
const READ = ['orders.read'] as const;
let mockOrderId = LISTED_ORDER_ID;
let mockSessionPending = false;
let mockMonitor: ConnectivityMonitor | undefined;
let mockDraftCookie: () => string | Promise<string>;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));
let mockSelection = createWorkspaceSelectionProof();
let mockClient: ReturnType<typeof createApiClient>;
let mockRoot: ReturnType<typeof createRootSessionProofFixture>;
let mockWorkspace = { id: WORKSPACE_ID, permissions: [...READ] };
const mockSessionListeners = new Set<() => void>();

function mockSnapshot() {
  return {
    isPending: false,
    isRefetching: mockSessionPending,
    error: null,
    data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
  };
}
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSnapshot(),
    $store: {
      atoms: {
        session: {
          get: () => mockSnapshot(),
          listen: (notify: () => void) => {
            mockSessionListeners.add(notify);
            return () => {
              mockSessionListeners.delete(notify);
            };
          },
        },
      },
    },
    getCookie: () => mockDraftCookie(),
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
let queryClient: QueryClient;
let draftResponse: () => Response | Promise<Response>;
let detailResponse: () => Response | Promise<Response>;
let readCookie: () => string | Promise<string>;

function detailOrder() {
  return {
    ...createdOrderBody().order,
    id: LISTED_ORDER_ID,
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 900 },
  };
}
function draftOrder(order = detailOrder()) {
  // The staged server projection strips private fields; no fake draft is built from UI cache.
  return invoiceDraftOrderSchema.parse({
    id: order.id,
    version: order.version,
    orderNumber: order.orderNumber,
    currency: order.currency,
    status: order.status,
    paymentStatus: order.paymentStatus,
    totals: order.totals,
    payment: order.payment,
    items: order.items.map(({ variantId: _variantId, sku: _sku, ...line }) => line),
  });
}
function normalDraft() {
  return Response.json({ memberId: MEMBER_ID, workspaceId: WORKSPACE_ID, order: draftOrder() });
}
function callsTo(suffix: string) {
  return fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith(suffix));
}
function commitSelection() {
  mockSelection.commit(WORKSPACE_ID, READ.join(','), {
    userId: USER,
    sessionId: SESSION,
    client: mockClient,
  });
}
function notifySession() {
  mockRoot.notify();
  mockSessionListeners.forEach((notify) => notify());
}
function Wrapper({ children }: PropsWithChildren) {
  const Root = mockRoot.Wrapper;
  return (
    <Root>
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={mockClient}>{children}</ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    </Root>
  );
}
let browser: ReturnType<typeof installFakeBrowser>;
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const appListeners = new Set<(state: AppStateStatus) => void>();
let networkEvent: ((reading: ConnectivityReading) => void) | undefined;
function publishAppState(state: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: state,
  });
  mockMonitor?.handleAppState(state);
  appListeners.forEach((callback) => callback(state));
}
function native(
  os: 'ios' | 'android',
  reading: ConnectivityReading | null = { isConnected: true, isServiceReachable: true }
) {
  browser.restore();
  jest.replaceProperty(Platform, 'OS', os);
  if (!reading) return;
  mockMonitor = createConnectivityMonitor({
    fetch: async () => reading,
    subscribe(listener) {
      networkEvent = listener;
      return () => {
        if (networkEvent === listener) networkEvent = undefined;
      };
    },
  });
  mockMonitor.start('active');
}

const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');

beforeEach(() => {
  resetRouterMock();
  mockMonitor = undefined;
  networkEvent = undefined;
  publishAppState('active');
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
    const callback = listener as (state: AppStateStatus) => void;
    if (event === 'change') appListeners.add(callback);
    return {
      remove: () => {
        appListeners.delete(callback);
      },
    };
  });
  fetchMock.mockReset();
  mockSessionPending = false;
  mockOrderId = LISTED_ORDER_ID;
  mockSessionListeners.clear();
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...READ] };
  mockRoot = createRootSessionProofFixture(mockSnapshot);
  readCookie = () => 'TEST-ONLY synthetic cookie';
  mockDraftCookie = () => 'TEST-ONLY private draft cookie';
  mockClient = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie: () => readCookie() },
  });
  mockSelection = createWorkspaceSelectionProof();
  commitSelection();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  browser = installFakeBrowser();
  Object.defineProperties(document, {
    visibilityState: { value: 'visible' },
    hasFocus: { value: () => true },
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  onlineManager.setOnline(true);
  draftResponse = normalDraft;
  detailResponse = () => Response.json({ order: detailOrder() });
  fetchMock.mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/write-capabilities'))
      return Response.json(capabilityFor({ permissions: [...READ] }));
    if (pathname.endsWith('/invoice-draft') && init?.method === 'POST') return draftResponse();
    if (pathname.endsWith('/orders/' + LISTED_ORDER_ID) && init?.method === 'GET')
      return detailResponse();
    throw new Error('Unexpected synthetic request');
  });
  jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
});
afterEach(() => {
  mockMonitor?.stop();
  appListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
  browser.restore();
  jest.restoreAllMocks();
  if (originalOnline) Object.defineProperty(navigator, 'onLine', originalOnline);
  else Reflect.deleteProperty(navigator, 'onLine');
  onlineManager.setOnline(true);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: originalWindow, screen: originalScreen }));

async function mount() {
  return render(<OrderDetailRoute />, { wrapper: Wrapper });
}
async function open() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Preview invoice draft' }));
}

it.each([390, 1280])(
  'opens the real order route preview at width %i only after explicit review',
  async (width) => {
    const size = { width, height: 900, scale: 1, fontScale: 1 };
    Dimensions.set({ window: size, screen: size });
    await mount();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(callsTo('/invoice-draft')).toHaveLength(0);
    expect(callsTo('/write-capabilities')).toHaveLength(1);
    await open();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
    expect(screen.getByText(/Not sent/)).toBeOnTheScreen();
    expect(callsTo('/invoice-draft')).toHaveLength(1);
    const [, init] = callsTo('/invoice-draft')[0]!;
    expect(init?.cache).toBe('no-store');
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER_ID });
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method !== 'GET')).toHaveLength(1);
  }
);

it('does not admit an unattested workspace selection', async () => {
  mockSelection.commit(WORKSPACE_ID, READ.join(','));
  await mount();
  expect(await screen.findByTestId('order-detail-host-waiting')).toBeOnTheScreen();
  expect(callsTo('/orders/' + LISTED_ORDER_ID)).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
  expect(callsTo('/write-capabilities')).toHaveLength(0);
  expect(callsTo('/invoice-draft')).toHaveLength(0);
});

it('withholds the detail and draft after an actual current refusal', async () => {
  draftResponse = () =>
    Response.json({ error: { code: 'forbidden', message: 'SECRET-ONLY' } }, { status: 403 });
  await mount();
  await open();
  await screen.findByTestId('order-detail-read-error');
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(screen.queryByText('SECRET-ONLY')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
});

it('drops a pending draft across an offline to online ABA without reopening', async () => {
  let settle!: (value: Response) => void;
  draftResponse = () =>
    new Promise<Response>((resolve) => {
      settle = resolve;
    });
  await mount();
  await open();
  await waitFor(() => expect(callsTo('/invoice-draft')).toHaveLength(1));
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    settle(normalDraft());
  });
  await screen.findByRole('button', { name: 'Preview invoice draft' });
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(callsTo('/invoice-draft')).toHaveLength(1);
});

it('drops a pending draft after the actual root proof retires in a same-tick session ABA', async () => {
  let settle!: (value: Response) => void;
  draftResponse = () =>
    new Promise<Response>((resolve) => {
      settle = resolve;
    });
  await mount();
  await open();
  await waitFor(() => expect(callsTo('/invoice-draft')).toHaveLength(1));
  await act(async () => {
    mockSessionPending = true;
    notifySession();
    mockSessionPending = false;
    notifySession();
    settle(normalDraft());
  });
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(callsTo('/invoice-draft')).toHaveLength(1);
});

it('retires the displayed draft on a fresh order detail read, including unchanged order version', async () => {
  await mount();
  await open();
  expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
  const changed = {
    ...detailOrder(),
    paymentStatus: 'partially_paid',
    payment: { paidMinor: 300, refundedMinor: 0, netPaidMinor: 300, remainingMinor: 600 },
  };
  detailResponse = () => Response.json({ order: changed });
  draftResponse = () =>
    Response.json({
      memberId: MEMBER_ID,
      workspaceId: WORKSPACE_ID,
      order: draftOrder(changed),
    });
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['orders', 'detail', WORKSPACE_ID] });
  });
  await screen.findByRole('button', { name: 'Preview invoice draft' });
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(callsTo('/invoice-draft')).toHaveLength(1);
  await open();
  expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
  expect(callsTo('/invoice-draft')).toHaveLength(2);
  expect(screen.getByTestId('invoice-draft-order-remaining')).toHaveTextContent(/₹6\.00/);
});

it('withholds an attested draft whose ledger snapshot changed before the visible detail was refreshed', async () => {
  const changed = {
    ...detailOrder(),
    paymentStatus: 'partially_paid',
    payment: { paidMinor: 300, refundedMinor: 0, netPaidMinor: 300, remainingMinor: 600 },
  };
  draftResponse = () =>
    Response.json({
      memberId: MEMBER_ID,
      workspaceId: WORKSPACE_ID,
      order: draftOrder(changed),
    });
  await mount();
  await open();
  await waitFor(() => expect(callsTo('/invoice-draft')).toHaveLength(1));
  expect(await screen.findByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
});

it('retires the pending draft across blur then focus before the response arrives', async () => {
  let settle!: (value: Response) => void;
  draftResponse = () =>
    new Promise<Response>((resolve) => {
      settle = resolve;
    });
  await mount();
  await open();
  await waitFor(() => expect(callsTo('/invoice-draft')).toHaveLength(1));
  await act(async () => {
    blurRoute();
    focusRoute();
    settle(normalDraft());
  });
  await screen.findByRole('button', { name: 'Preview invoice draft' });
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(callsTo('/invoice-draft')).toHaveLength(1);
});

it('latches the original still-live detail refusal after the seller closes a pending draft', async () => {
  let settle!: (value: Response) => void;
  draftResponse = () =>
    new Promise<Response>((resolve) => {
      settle = resolve;
    });
  await mount();
  await open();
  await waitFor(() => expect(callsTo('/invoice-draft')).toHaveLength(1));
  await fireEvent.press(screen.getByRole('button', { name: 'Close invoice draft' }));
  expect(await screen.findByRole('button', { name: 'Preview invoice draft' })).toBeOnTheScreen();
  await act(async () => {
    settle(
      Response.json({ error: { code: 'forbidden', message: 'SECRET-ONLY' } }, { status: 403 })
    );
  });
  expect(await screen.findByTestId('order-detail-read-error')).toBeOnTheScreen();
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(screen.queryByText('SECRET-ONLY')).toBeNull();
});

it.each(['close', 'blur'])(
  'never sends a capability GET delayed in credential lookup after immediate %s retirement',
  async (retirement) => {
    await mount();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    let settle!: (cookie: string) => void;
    const pending = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          settle = resolve;
        })
    );
    readCookie = pending;
    await open();
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    expect(callsTo('/write-capabilities')).toHaveLength(1);
    await act(async () => {
      if (retirement === 'close') {
        // Deliver retained UI callback within the same act, before React can unmount the reader.
        fireEvent.press(screen.getByRole('button', { name: 'Close invoice draft' }));
      } else {
        blurRoute();
        readCookie = () => 'TEST-ONLY fresh synthetic cookie';
        focusRoute();
      }
      settle('TEST-ONLY late synthetic cookie');
    });
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(callsTo('/write-capabilities')).toHaveLength(retirement === 'blur' ? 2 : 1);
    expect(callsTo('/invoice-draft')).toHaveLength(0);
    readCookie = () => 'TEST-ONLY fresh synthetic cookie';
    await open();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(callsTo('/write-capabilities')).toHaveLength(retirement === 'blur' ? 3 : 2);
    expect(callsTo('/invoice-draft')).toHaveLength(1);
  }
);

it.each(['ios', 'android'] as const)(
  'opens a native %s draft only after the exact actor and explicit tap are proved',
  async (os) => {
    native(os);
    await mount();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(callsTo('/invoice-draft')).toHaveLength(0);
    expect(callsTo('/write-capabilities')).toHaveLength(1);
    await open();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
    expect(screen.getByText(/Not sent/)).toBeOnTheScreen();
    expect(callsTo('/invoice-draft')).toHaveLength(1);
    const [, init] = callsTo('/invoice-draft')[0]!;
    expect(new Headers(init?.headers).get('Cookie')).toBe('TEST-ONLY private draft cookie');
    expect(init?.cache).toBe('no-store');
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER_ID });
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method !== 'GET')).toHaveLength(1);
  }
);

it.each([null, { isConnected: true, isServiceReachable: null }])(
  'withholds the native draft and order reads without positive service proof %p',
  async (reading) => {
    native('ios', reading);
    await mount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('order-detail-host-waiting')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  }
);

it.each(['foreground', 'network'] as const)(
  'retired native %s ABA cannot dispatch a held invoice cookie or reopen the old draft',
  async (retirement) => {
    native('android');
    await mount();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    let settle!: (cookie: string) => void;
    const pending = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          settle = resolve;
        })
    );
    mockDraftCookie = pending;
    await open();
    await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
    expect(callsTo('/invoice-draft')).toHaveLength(0);
    await act(async () => {
      if (retirement === 'foreground') {
        publishAppState('background');
        publishAppState('active');
      } else {
        networkEvent?.({ isConnected: false, isServiceReachable: false });
        networkEvent?.({ isConnected: true, isServiceReachable: true });
      }
      mockDraftCookie = () => 'TEST-ONLY fresh draft cookie';
      settle('TEST-ONLY retired draft cookie');
    });
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(callsTo('/invoice-draft')).toHaveLength(0);
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
    await open();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(callsTo('/invoice-draft')).toHaveLength(1);
    expect(new Headers(callsTo('/invoice-draft')[0]![1]?.headers).get('Cookie')).toBe(
      'TEST-ONLY fresh draft cookie'
    );
  }
);

it('does not display a native draft attested to a different member', async () => {
  native('ios');
  draftResponse = () =>
    Response.json({
      memberId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      workspaceId: WORKSPACE_ID,
      order: draftOrder(),
    });
  await mount();
  await open();
  expect(await screen.findByTestId('invoice-draft-unavailable')).toBeOnTheScreen();
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(callsTo('/invoice-draft')).toHaveLength(1);
});

it('actual current native refusal retires the canonical detail without leaking its body', async () => {
  native('android');
  draftResponse = () =>
    Response.json({ error: { code: 'forbidden', message: 'SECRET-ONLY' } }, { status: 403 });
  await mount();
  await open();
  expect(await screen.findByTestId('order-detail-read-error')).toBeOnTheScreen();
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
  expect(screen.queryByText('SECRET-ONLY')).toBeNull();
});
