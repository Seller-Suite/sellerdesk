import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor } from '@/providers/types';
import { blurRoute, focusRoute, resetRouterMock } from '../../utils/customerRouterMock';
import { router } from 'expo-router';
import type { PropsWithChildren } from 'react';

import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { installFakeBrowser } from '../../utils/fakeBrowser';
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
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION = 'TEST-ONLY session';
let mockSessionId = SESSION;
const READ = ['orders.read'] as const;
let mockOrderId: unknown = LISTED_ORDER_ID;
let withRoot = true;
let mockMonitor: ConnectivityMonitor | undefined;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));
let mockSessionPending = false;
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
    data: { user: { id: USER }, session: { id: mockSessionId, userId: USER } },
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
    getCookie: jest.fn(),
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
let detailResponse: () => Response | Promise<Response>;
let capabilityResponse: () => Response | Promise<Response>;
let returnPositionResponse: () => Response | Promise<Response>;
let readCookie: () => string | Promise<string>;

function detailOrder() {
  return {
    ...createdOrderBody().order,
    id: LISTED_ORDER_ID,
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 900 },
  };
}
function returnedOrder() {
  return {
    ...detailOrder(),
    status: 'delivered',
    fulfilmentStatus: 'delivered',
    returnStatus: 'received',
  };
}
function positionReply(overrides: Record<string, unknown> = {}) {
  const order = returnedOrder();
  return Response.json(
    {
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: USER,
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
        ...overrides,
      },
    },
    { headers: { 'cache-control': 'private, no-store' } }
  );
}
function returnedDetail() {
  detailResponse = () => Response.json({ order: returnedOrder() });
}
function callsTo(suffix: string) {
  return fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith(suffix));
}
function commitSelection() {
  mockSelection.commit(WORKSPACE_ID, READ.join(','), {
    userId: USER,
    sessionId: mockSessionId,
    client: mockClient,
  });
}
function notifySession() {
  mockRoot.notify();
  mockSessionListeners.forEach((notify) => notify());
}
function Passthrough({ children }: PropsWithChildren) {
  return children;
}
function Wrapper({ children }: PropsWithChildren) {
  const Root = withRoot ? mockRoot.Wrapper : Passthrough;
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
const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const appListeners = new Set<(state: AppStateStatus) => void>();
function publishAppState(state: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', {
    value: state,
    configurable: true,
    writable: true,
  });
  appListeners.forEach((listener) => listener(state));
}
function native(os: 'ios' | 'android') {
  browser.restore();
  jest.replaceProperty(Platform, 'OS', os);
  const monitor = createConnectivityMonitor({
    fetch: async () => ({ isConnected: true, isServiceReachable: true }),
    subscribe: () => () => undefined,
  });
  mockMonitor = monitor;
  monitor.start('active');
}
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');

beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  Object.keys(mockButtons).forEach((key) => delete mockButtons[key]);
  withRoot = true;
  mockMonitor = undefined;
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
  mockSessionId = SESSION;
  mockOrderId = LISTED_ORDER_ID;
  mockSessionListeners.clear();
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...READ] };
  mockRoot = createRootSessionProofFixture(mockSnapshot);
  readCookie = () => 'TEST-ONLY synthetic cookie';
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
  detailResponse = () => Response.json({ order: detailOrder() });
  capabilityResponse = () => Response.json(capabilityFor({ permissions: [...READ] }));
  returnPositionResponse = () => positionReply();
  fetchMock.mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/write-capabilities')) return capabilityResponse();
    if (pathname.endsWith('/return-position/actor-bound') && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({
        expectedMemberId: MEMBER_ID,
        expectedUserId: USER,
      });
      return returnPositionResponse();
    }
    if (pathname.endsWith('/orders/' + LISTED_ORDER_ID) && init?.method === 'GET')
      return detailResponse();
    throw new Error('Unexpected synthetic request');
  });
  jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
});
afterEach(() => {
  mockMonitor?.stop();
  browser.restore();
  jest.restoreAllMocks();
  appListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
  if (originalOnline) Object.defineProperty(navigator, 'onLine', originalOnline);
  else Reflect.deleteProperty(navigator, 'onLine');
  onlineManager.setOnline(true);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: originalWindow, screen: originalScreen }));

async function mount() {
  return render(<OrderDetailRoute />, { wrapper: Wrapper });
}
const reads = () => callsTo('/orders/' + LISTED_ORDER_ID);
it('does not send a direct detail without canonical root receipt', async () => {
  withRoot = false;
  await mount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.getByTestId('order-detail-host-waiting')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});
it('does not send a direct detail without attested workspace selection', async () => {
  mockSelection.commit(WORKSPACE_ID, READ.join(','));
  await mount();
  expect(screen.getByTestId('order-detail-host-waiting')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each([undefined, ['bad'], 'invalid'])('does not guess an invalid route id: %p', async (id) => {
  mockOrderId = id;
  await mount();
  expect(screen.getByText('Order not found')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each(['ios', 'android'] as const)(
  'proves native %s member before the no-store read',
  async (os) => {
    native(os);
    await mount();
    expect(await screen.findByTestId('order-detail-screen')).toBeOnTheScreen();
    await waitFor(() => expect(reads()).toHaveLength(1));
    expect(callsTo('/write-capabilities')).toHaveLength(1);
    expect(new Headers(reads()[0]![1]?.headers).get('Cookie')).toContain('synthetic cookie');
    expect(reads()[0]![1]?.cache).toBe('no-store');
    expect(fetchMock.mock.calls.every(([, i]) => i?.method === 'GET')).toBe(true);
    expect(await screen.findByRole('button', { name: 'Preview invoice draft' })).toBeOnTheScreen();
    expect(callsTo('/invoice-draft')).toHaveLength(0);
  }
);
it('does not display an otherwise valid mismatched order', async () => {
  detailResponse = () =>
    Response.json({
      order: {
        ...detailOrder(),
        id: '22222222-2222-4222-8222-222222222222',
        orderNumber: 'PRIVATE-WRONG-ORDER',
      },
    });
  await mount();
  await screen.findByTestId('order-detail-read-error');
  expect(screen.queryByText('PRIVATE-WRONG-ORDER')).toBeNull();
});
it('retired direct route Back prevents a held credential from dispatching', async () => {
  let settle!: (value: string) => void;
  let calls = 0;
  readCookie = () =>
    ++calls === 1
      ? 'TEST-ONLY current'
      : new Promise((resolve) => {
          settle = resolve;
        });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  // Actual detail has its own loading Back; the route closes synchronously.
  const back = screen.getByRole('button', { name: /Back/ });
  await act(async () => {
    fireEvent.press(back);
    settle('TEST-ONLY late');
  });
  expect(router.back).toHaveBeenCalledTimes(1);
  expect(reads()).toHaveLength(0);
});
it('native foreground ABA suppresses the old held detail credential', async () => {
  native('ios');
  let settle!: (value: string) => void;
  let calls = 0;
  readCookie = () =>
    ++calls === 2
      ? new Promise((resolve) => {
          settle = resolve;
        })
      : 'TEST-ONLY fresh';
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  await act(async () => {
    publishAppState('background');
    publishAppState('active');
    settle('TEST-ONLY late');
  });
  await waitFor(() => expect(reads()).toHaveLength(1));
  expect(new Headers(reads()[0]![1]?.headers).get('Cookie')).toContain('fresh');
});
it('route focus ABA drops late actual body and fresh detail reopens', async () => {
  let settle!: (value: Response) => void;
  detailResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  const response = Response.json({ order: detailOrder() });
  const decode = jest.spyOn(response, 'json');
  detailResponse = () => Response.json({ order: detailOrder() });
  await act(async () => {
    blurRoute();
    focusRoute();
    settle(response);
  });
  await waitFor(() => expect(reads()).toHaveLength(2));
  expect(decode).not.toHaveBeenCalled();
});

it.each(['session', 'selection'] as const)(
  'ignores a retained neutral Back in a committed %s ABA before React renders',
  async (kind) => {
    withRoot = false;
    await mount();
    expect(screen.getByRole('button', { name: 'Back to orders' })).toBeOnTheScreen();
    const old = mockButtons['Back to orders']!.at(-1)!;
    await act(async () => {
      if (kind === 'session') {
        mockSessionId = 'REPLACEMENT';
        notifySession();
        mockSessionId = SESSION;
        notifySession();
      } else {
        mockSelection.commit('22222222-2222-4222-8222-222222222222', READ.join(','), {
          userId: USER,
          sessionId: SESSION,
          client: mockClient,
        });
        commitSelection();
      }
      old();
    });
    expect(router.back).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  }
);
it('ignores an old actual refusal after a settled session A→B→A before React renders', async () => {
  let settle!: (value: Response) => void;
  detailResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  detailResponse = () => Response.json({ order: detailOrder() });
  const refused = Response.json(
    { error: { code: 'forbidden', message: 'PRIVATE' } },
    { status: 403 }
  );
  const decode = jest.spyOn(refused, 'json');
  await act(async () => {
    mockSessionId = 'REPLACEMENT';
    notifySession();
    mockSessionId = SESSION;
    notifySession();
    settle(refused);
  });
  await waitFor(() => expect(reads()).toHaveLength(2));
  expect(await screen.findByTestId('order-detail-screen')).toBeOnTheScreen();
  expect(decode).not.toHaveBeenCalled();
  expect(screen.queryByText('PRIVATE')).toBeNull();
});
it('latches a genuine late refusal through temporary same-actor focus retirement and clears private cache', async () => {
  let settle!: (response: Response) => void;
  detailResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  const denied = Response.json(
    { error: { code: 'forbidden', message: 'PRIVATE' } },
    { status: 403 }
  );
  const decode = jest.spyOn(denied, 'json');
  await act(async () => {
    blurRoute();
    settle(denied);
  });
  await act(async () => {
    focusRoute();
  });
  await screen.findByTestId('order-detail-host-denied');
  expect(reads()).toHaveLength(1);
  expect(queryClient.getQueriesData({ queryKey: ['orders'] })).toHaveLength(0);
  expect(decode).not.toHaveBeenCalled();
});

it('does not send even a capability read without positive native reachability proof', async () => {
  browser.restore();
  jest.replaceProperty(Platform, 'OS', 'ios');
  await mount();
  expect(screen.getByTestId('order-detail-host-waiting')).toBeOnTheScreen();
  expect(fetchMock).not.toHaveBeenCalled();
});
it.each(['missing-member', 'wrong-workspace', 'wrong-grant', 'refusal'] as const)(
  'does not send any private detail after an invalid member proof: %s',
  async (kind) => {
    capabilityResponse = () => {
      const good = capabilityFor({ permissions: [...READ] });
      if (kind === 'missing-member') return Response.json({ ...good, memberId: undefined });
      if (kind === 'wrong-workspace')
        return Response.json({ ...good, workspaceId: '22222222-2222-4222-8222-222222222222' });
      if (kind === 'wrong-grant') return Response.json({ ...good, permissions: ['orders.create'] });
      return Response.json({ error: { code: 'forbidden', message: 'PRIVATE' } }, { status: 403 });
    };
    await mount();
    await waitFor(() => expect(callsTo('/write-capabilities')).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(reads()).toHaveLength(0);
    expect(screen.queryByTestId('order-detail-screen')).toBeNull();
    expect(screen.queryByText('PRIVATE')).toBeNull();
  }
);

const positionReads = () => callsTo('/return-position/actor-bound');
it.each(['web', 'ios', 'android'] as const)(
  'actual %s canonical detail reads exact return position without any restock writer',
  async (os) => {
    if (os !== 'web') native(os);
    returnedDetail();
    await mount();
    await screen.findByTestId('return-stock-read-only');
    expect(positionReads()).toHaveLength(1);
    expect(positionReads()[0]![1]?.cache).toBe('no-store');
    expect(screen.queryByTestId('restock-form')).toBeNull();
    expect(callsTo('/return-position')).toHaveLength(0);
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && !String(url).endsWith('/return-position/actor-bound')
      )
    ).toEqual([]);
  }
);
it('hides stale figures during actual read-only refresh and old callback cannot repeat', async () => {
  returnedDetail();
  await mount();
  await screen.findByTestId('return-stock-read-only');
  const old = mockButtons['Refresh stock record']!.at(-1)!;
  let settle!: (value: Response) => void;
  returnPositionResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await act(async () => {
    old();
    old();
  });
  await waitFor(() => expect(settle).toBeDefined());
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
  expect(positionReads()).toHaveLength(2);
  await act(async () => settle(positionReply()));
  await screen.findByTestId('return-stock-read-only');
  await act(async () => old());
  expect(positionReads()).toHaveLength(2);
});
it('refuses mismatched return position line/version rather than show private figures', async () => {
  returnedDetail();
  returnPositionResponse = () => positionReply({ orderVersion: 999 });
  await mount();
  await screen.findByTestId('return-stock-error');
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
  expect(screen.queryByTestId('restock-form')).toBeNull();
});
it('retired focus ABA never decodes late private return record, fresh position may reopen', async () => {
  returnedDetail();
  let settle!: (value: Response) => void;
  returnPositionResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  const late = positionReply();
  const decode = jest.spyOn(late, 'json');
  returnPositionResponse = () => positionReply();
  await act(async () => {
    blurRoute();
    focusRoute();
    settle(late);
  });
  await screen.findByTestId('return-stock-read-only');
  expect(positionReads()).toHaveLength(2);
  expect(decode).not.toHaveBeenCalled();
});
it('native held private return credential retires before dispatch on direct Back', async () => {
  native('ios');
  returnedDetail();
  let calls = 0;
  let settle!: (value: string) => void;
  readCookie = () =>
    ++calls === 3
      ? new Promise((resolve) => {
          settle = resolve;
        })
      : 'TEST-ONLY current';
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: /Back/ }));
    settle('TEST-ONLY late');
  });
  expect(positionReads()).toHaveLength(0);
  expect(screen.queryByTestId('return-stock-read-only')).toBeNull();
});
it('same-actor late concrete return refusal locks original detail after focus retirement', async () => {
  returnedDetail();
  let settle!: (value: Response) => void;
  returnPositionResponse = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await mount();
  await waitFor(() => expect(settle).toBeDefined());
  const denied = Response.json({ error: { message: 'PRIVATE' } }, { status: 403 });
  const decode = jest.spyOn(denied, 'json');
  await act(async () => {
    blurRoute();
    settle(denied);
  });
  await act(async () => focusRoute());
  await screen.findByTestId('order-detail-host-denied');
  expect(positionReads()).toHaveLength(1);
  expect(decode).not.toHaveBeenCalled();
  expect(screen.queryByText('PRIVATE')).toBeNull();
});
