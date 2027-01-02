import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import { invoiceDraftOrderSchema, type Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ComponentProps, PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { installFakeBrowser } from '../../utils/fakeBrowser';
import {
  capabilityFor,
  createdOrderBody,
  listedOrder,
  LISTED_ORDER_ID,
  MEMBER_ID,
  WORKSPACE_ID,
} from '../../utils/ordersRouteHarness';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';

const READ = ['orders.read'] as const;
let mockWorkspace: { id: string; permissions: Permission[] };
let mockPending = false;
const USER = 'TEST-ONLY embedded invoice user';
const SESSION = 'TEST-ONLY embedded invoice session';
const OTHER_MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const mockSnapshot = () => ({
  data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
  isPending: false,
  isRefetching: mockPending,
  error: null,
});
const mockAtom = createMirroredSessionAtom(mockSnapshot);
const mockFocusSubscriptions = new Map<object, { start: () => void; stop: () => void }>();
let mockFocused = true;
let mockRoot: ReturnType<typeof createRootSessionProofFixture>;
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
let mockRetainedPreview: (() => void) | undefined;
let client: ApiClient;
let cache: QueryClient;
let browser: ReturnType<typeof installFakeBrowser>;
let mockMonitor: ConnectivityMonitor | undefined;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));

jest.mock('expo-router', () => ({
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn() },
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useLayoutEffect } = jest.requireActual('react');
    useLayoutEffect(() => {
      const token = {};
      let cleanup: void | (() => void);
      const start = () => {
        cleanup = effect();
      };
      const stop = () => {
        if (typeof cleanup === 'function') cleanup();
        cleanup = undefined;
      };
      mockFocusSubscriptions.set(token, { start, stop });
      if (mockFocused) start();
      return () => {
        stop();
        mockFocusSubscriptions.delete(token);
      };
    }, [effect]);
  },
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSnapshot(),
    $store: {
      atoms: {
        get session() {
          return mockAtom.atom;
        },
      },
    },
    getCookie: () => 'session=TEST-ONLY',
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.label === 'Preview invoice draft' && props.onPress)
        mockRetainedPreview = () => props.onPress?.({} as never);
      return <actual.Button {...props} />;
    },
  };
});

const oldOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
const oldAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const oldWindow = Dimensions.get('window');
const oldScreen = Dimensions.get('screen');
beforeEach(() => {
  mockFocused = true;
  mockMonitor = undefined;
  mockPending = false;
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...READ] };
  mockFocusSubscriptions.clear();
  mockRetainedPreview = undefined;
  mockRoot = createRootSessionProofFixture(mockSnapshot);
  mockSelection = createWorkspaceSelectionProof();
  browser = installFakeBrowser();
  Object.defineProperties(document, {
    visibilityState: { value: 'visible' },
    hasFocus: { value: () => true },
  });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  onlineManager.setOnline(true);
  Dimensions.set(buildWindow(390));
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
  });
});
afterEach(async () => {
  await act(async () => cleanup());
  mockMonitor?.stop();
  if (oldAppState) Object.defineProperty(AppState, 'currentState', oldAppState);
  cache.clear();
  mockSelection.retire();
  mockFocusSubscriptions.clear();
  browser.restore();
  jest.restoreAllMocks();
  if (oldOnline) Object.defineProperty(navigator, 'onLine', oldOnline);
  else Reflect.deleteProperty(navigator, 'onLine');
  onlineManager.setOnline(true);
  Dimensions.set({ window: oldWindow, screen: oldScreen });
});

function focus(value: boolean) {
  if (mockFocused === value) return;
  mockFocused = value;
  for (const sub of [...mockFocusSubscriptions.values()]) {
    if (value) sub.start();
    else sub.stop();
  }
}

function detailOrder() {
  const order = listedOrder();
  return {
    ...createdOrderBody(order.customerId, order.orderNumber).order,
    id: order.id,
    payment: order.payment,
  };
}
function invoiceResponse(memberId = MEMBER_ID) {
  const order = detailOrder();
  const draft = invoiceDraftOrderSchema.parse({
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
  return Response.json({ workspaceId: WORKSPACE_ID, memberId, order: draft });
}
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Real SDK/root/selection, fake synthetic HTTP transport only. No request can fall through to a live service. */
async function mount(
  server: {
    draft?: () => Response | Promise<Response>;
    invoiceMember?: string;
    permissions?: Permission[];
    payment?: () => Response | Promise<Response>;
  } = {}
) {
  mockWorkspace = { id: WORKSPACE_ID, permissions: server.permissions ?? [...READ] };
  let capabilityReads = 0;
  const calls: { path: string; method: string; cache?: RequestCache; body?: unknown }[] = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    ).pathname;
    const method = init?.method ?? 'GET';
    calls.push({
      path,
      method,
      cache: init?.cache,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (path.endsWith('/write-capabilities') && method === 'GET') {
      capabilityReads++;
      return Response.json(
        capabilityFor({
          permissions: mockWorkspace.permissions,
          memberId: capabilityReads === 1 ? MEMBER_ID : (server.invoiceMember ?? MEMBER_ID),
        })
      );
    }
    if (path.endsWith('/orders') && method === 'GET')
      return Response.json({ items: [listedOrder()], nextCursor: null });
    if (path.endsWith('/orders/' + LISTED_ORDER_ID) && method === 'GET')
      return Response.json({ order: detailOrder() });
    if (path.endsWith('/invoice-draft') && method === 'POST')
      return server.draft?.() ?? invoiceResponse();
    if (path.endsWith('/payments') && method === 'POST' && server.payment) return server.payment();
    throw new Error('Unexpected synthetic request: ' + method + ' ' + path);
  });
  client = createApiClient('https://example.invalid', {
    fetch: fetchMock,
    auth:
      Platform.OS === 'web'
        ? { usesBrowserCookies: true }
        : { usesBrowserCookies: false, getCookie: () => 'session=TEST-ONLY' },
  });
  jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
  mockSelection.commit(WORKSPACE_ID, [...mockWorkspace.permissions].sort().join(','), {
    userId: USER,
    sessionId: SESSION,
    client,
  });
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={cache}>
        <ApiClientProvider client={client}>
          <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
            <mockRoot.Wrapper>{children}</mockRoot.Wrapper>
          </ThemeModeProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    );
  }
  await render(<OrdersRoute />, { wrapper: Wrapper });
  return {
    drafts: () => calls.filter((call) => call.path.endsWith('/invoice-draft')),
    payments: () => calls.filter((call) => call.path.endsWith('/payments')),
    capabilities: () => calls.filter((call) => call.path.endsWith('/write-capabilities')),
    nonGets: () => calls.filter((call) => call.method !== 'GET'),
  };
}
async function openOrder() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
}
async function preview() {
  await fireEvent.press(await screen.findByRole('button', { name: 'Preview invoice draft' }));
}

it.each([390, 1280])(
  'opens actual embedded invoice preview using the exact root actor at width %i',
  async (width) => {
    Dimensions.set(buildWindow(width));
    const server = await mount();
    await openOrder();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(server.capabilities()).toHaveLength(1);
    expect(server.drafts()).toHaveLength(0);
    await preview();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
    expect(screen.getByText(/Not sent/)).toBeOnTheScreen();
    expect(server.capabilities()).toHaveLength(2);
    expect(server.nonGets()).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: `/api/workspaces/${WORKSPACE_ID}/orders/${LISTED_ORDER_ID}/invoice-draft`,
        cache: 'no-store',
        body: { expectedMemberId: MEMBER_ID },
      }),
    ]);
  }
);

it.each(['Back', 'offline ABA', 'focus ABA'] as const)(
  'drops a pending private draft after %s and requires a fresh explicit preview',
  async (retirement) => {
    const held = deferred();
    let count = 0;
    const server = await mount({ draft: () => (++count === 1 ? held.promise : invoiceResponse()) });
    await openOrder();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    const stalePreview = mockRetainedPreview!;
    await preview();
    await waitFor(() => expect(server.drafts()).toHaveLength(1));
    const late = invoiceResponse();
    const readJson = jest.spyOn(late, 'json');
    try {
      if (retirement === 'Back') {
        await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
        await screen.findByRole('button', { name: 'Open order ORD-000001' });
        await openOrder();
      } else {
        await act(async () => {
          if (retirement === 'offline ABA') {
            onlineManager.setOnline(false);
            onlineManager.setOnline(true);
          } else {
            focus(false);
            focus(true);
          }
        });
      }
      await screen.findByRole('button', { name: 'Preview invoice draft' });
      await act(async () => {
        stalePreview();
        held.resolve(late);
      });
      expect(readJson).not.toHaveBeenCalled();
      expect(server.drafts()).toHaveLength(1);
      expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
      await preview();
      expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
      expect(server.drafts()).toHaveLength(2);
    } finally {
      held.resolve(late);
    }
  }
);

it('refuses the invoice when its independently attested member differs from the directory member', async () => {
  const server = await mount({ invoiceMember: OTHER_MEMBER });
  await openOrder();
  await preview();
  expect(await screen.findByTestId('invoice-draft-entry-unavailable')).toBeOnTheScreen();
  expect(server.capabilities()).toHaveLength(2);
  expect(server.drafts()).toHaveLength(0);
  expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
});

it('a late actual invoice 403 after Back retires the reopened order in the same stable visit', async () => {
  const held = deferred();
  const server = await mount({ draft: () => held.promise });
  await openOrder();
  await preview();
  await waitFor(() => expect(server.drafts()).toHaveLength(1));
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    await openOrder();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    await act(async () =>
      held.resolve(
        Response.json(
          { error: { code: 'forbidden', message: 'TEST-ONLY hidden refusal' } },
          { status: 403 }
        )
      )
    );
    expect(
      await screen.findByText('Order access changed. Reopen the workspace and try again.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
    expect(screen.queryByText('TEST-ONLY hidden refusal')).toBeNull();
    expect(server.drafts()).toHaveLength(1);
  } finally {
    held.resolve(Response.json({}, { status: 403 }));
  }
});

it('latches a late actual invoice refusal from the captured visit after a same-auth root refresh', async () => {
  const held = deferred();
  const server = await mount({ draft: () => held.promise });
  await openOrder();
  await preview();
  await waitFor(() => expect(server.drafts()).toHaveLength(1));
  try {
    await act(async () => {
      mockPending = true;
      mockRoot.notify();
      mockAtom.notify();
      mockPending = false;
      mockRoot.notify();
      mockAtom.notify();
    });
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    await act(async () => held.resolve(Response.json({}, { status: 403 })));
    expect(
      await screen.findByText('Order access changed. Reopen the workspace and try again.')
    ).toBeOnTheScreen();
    expect(server.drafts()).toHaveLength(1);
  } finally {
    held.resolve(Response.json({}, { status: 403 }));
  }
});

it('retires an open draft on a pending and then ambiguous ledger entry even while the old order cache is idle', async () => {
  const held = deferred();
  const server = await mount({
    permissions: ['orders.read', 'orders.recordPayment'],
    payment: () => held.promise,
  });
  await openOrder();
  await preview();
  expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
  try {
    await fireEvent.changeText(await screen.findByTestId('ledger-payment-amount'), '1.00');
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
    await waitFor(() => expect(server.payments()).toHaveLength(1));
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
    await act(async () => held.resolve(Response.json({}, { status: 503 })));
    expect(await screen.findByTestId('ledger-payment-unresolved')).toBeOnTheScreen();
    expect(screen.queryByTestId('invoice-draft-preview')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Preview invoice draft' })).toBeNull();
    expect(server.drafts()).toHaveLength(1);
  } finally {
    held.resolve(Response.json({}, { status: 503 }));
  }
});

it.each(['ios', 'android'] as const)(
  'opens an actual native %s Orders landing draft only after explicit selection and preview',
  async (os) => {
    browser.restore();
    jest.replaceProperty(Platform, 'OS', os);
    Object.defineProperty(AppState, 'currentState', {
      configurable: true,
      writable: true,
      value: 'active',
    });
    mockMonitor = createConnectivityMonitor({
      fetch: async () => ({ isConnected: true, isServiceReachable: true }),
      subscribe: () => () => undefined,
    });
    mockMonitor.start('active');
    const server = await mount();
    expect(server.drafts()).toHaveLength(0);
    await openOrder();
    await screen.findByRole('button', { name: 'Preview invoice draft' });
    expect(server.drafts()).toHaveLength(0);
    await preview();
    expect(await screen.findByTestId('invoice-draft-preview')).toBeOnTheScreen();
    expect(screen.getByText(/Not issued/)).toBeOnTheScreen();
    expect(screen.getByText(/Not sent/)).toBeOnTheScreen();
    expect(server.drafts()).toEqual([
      {
        path: expect.stringContaining('/invoice-draft'),
        method: 'POST',
        cache: 'no-store',
        body: { expectedMemberId: MEMBER_ID },
      },
    ]);
    expect(server.nonGets()).toEqual(server.drafts());
  }
);
