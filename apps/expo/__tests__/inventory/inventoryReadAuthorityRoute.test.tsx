import { ApiClientProvider, createApiClient, type ApiAuthOptions } from '@repo/api-client';
import type { Permission, StockHistoryResponse } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

import InventoryRoute from '@/app/(workspace)/inventory';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { blurRoute, focusRoute, resetRouterMock } from '../utils/customerRouterMock';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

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

const W = '11111111-1111-4111-8111-111111111111';
const P = '33333333-3333-4333-8333-333333333333';
const V = '44444444-4444-4444-8444-444444444444';
const M = '66666666-6666-4666-8666-666666666666';
const permissions: Permission[] = ['products.read'];
let mockSelection = createWorkspaceSelectionProof();
let mockSession = {
  data: {
    user: { id: 'synthetic-user' },
    session: { id: 'synthetic-session', userId: 'synthetic-user' },
  },
  isPending: false,
  isRefetching: false,
  error: null as unknown,
};
const mockSessionListeners = new Set<() => void>();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockSession,
          listen: (listener: () => void) => {
            mockSessionListeners.add(listener);
            return () => {
              mockSessionListeners.delete(listener);
            };
          },
        },
      },
    },
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: W, permissions },
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
let mockMonitor: ConnectivityMonitor | undefined;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));

const variant = {
  id: V,
  productId: P,
  productName: 'SYNTHETIC shirt',
  label: 'SYNTHETIC blue',
  sku: 'SYNTHETIC-SKU',
  currency: 'INR',
  salePriceMinor: 12000,
  taxBasisPoints: 0,
  onHand: 9,
  reserved: 4,
  available: 5,
  version: 1,
};
const stock = () => Response.json({ items: [variant], cursor: null });
const history = (): Response =>
  Response.json({
    items: [
      {
        id: M,
        kind: 'deduct',
        source: 'order',
        occurredAt: '2026-12-30T10:00:00.000Z',
        variant: {
          id: V,
          productId: P,
          productName: variant.productName,
          variantLabel: variant.label,
          sku: variant.sku,
        },
        onHandDelta: -2,
        reservedDelta: -2,
        availableDelta: 0,
        availableBefore: null,
        availableAfter: null,
        order: null,
        actor: null,
        note: null,
      },
    ],
    access: { order: false, actor: false, note: false },
    nextCursor: null,
  } satisfies StockHistoryResponse);
const rejected = () =>
  Response.json({ error: { code: 'forbidden', message: 'Synthetic refusal' } }, { status: 403 });
let query: QueryClient;
let requests: {
  path: string;
  query: string;
  method: string;
  cache?: RequestCache;
  cookie: string | null;
}[];
let nextStock: (() => Promise<Response>) | undefined;
let nextHistory: (() => Promise<Response>) | undefined;
let client: ReturnType<typeof createApiClient>;
function makeClient(auth?: ApiAuthOptions) {
  return createApiClient('http://synthetic.test', {
    ...(auth ? { auth } : {}),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname;
      const method = init?.method ?? 'GET';
      if (
        method !== 'GET' ||
        ![
          `/api/workspaces/${W}/products/variants`,
          `/api/workspaces/${W}/inventory/stock-movements`,
        ].includes(path)
      ) {
        throw new Error('Unexpected synthetic read or mutation');
      }
      requests.push({
        path,
        query: url.search,
        method,
        cache: init?.cache,
        cookie: new Headers(init?.headers).get('Cookie'),
      });
      if (path.endsWith('/products/variants')) {
        const answer = nextStock;
        nextStock = undefined;
        return answer ? answer() : stock();
      }
      const answer = nextHistory;
      nextHistory = undefined;
      return answer ? answer() : history();
    },
  });
}
let root = createRootSessionProofFixture(() => mockSession);
let withRoot = true;
function commit() {
  mockSelection.commit(W, [...permissions].sort().join(','), {
    userId: mockSession.data.user.id,
    sessionId: mockSession.data.session.id,
    client,
  });
}
function signalSession() {
  mockSessionListeners.forEach((listener) => listener());
  root.notify();
}
const themeStorage = { read: () => 'light' as const, write: jest.fn() };
function Wrapper({ children }: PropsWithChildren) {
  const Root = root.Wrapper;
  return (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={query}>
        <ApiClientProvider client={client}>
          {withRoot ? <Root>{children}</Root> : children}
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}
function open() {
  return render(<InventoryRoute />, { wrapper: Wrapper });
}
function native(
  os: 'ios' | 'android',
  getCookie: ApiAuthOptions['getCookie'] = () => 'synthetic=current'
) {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  client = makeClient({ usesBrowserCookies: false, getCookie });
  const listeners = new Set<(reading: ConnectivityReading) => void>();
  const monitor = createConnectivityMonitor({
    fetch: async () => online,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  mockMonitor = monitor;
  monitor.start('active');
  commit();
  return {
    publish(reading: ConnectivityReading) {
      listeners.forEach((listener) => listener(reading));
    },
  };
}
const online = { isConnected: true, isServiceReachable: true };
const offline = { isConnected: false, isServiceReachable: false };
const stockReads = () => requests.filter(({ path }) => path.endsWith('/products/variants'));
const historyReads = () =>
  requests.filter(({ path }) => path.endsWith('/inventory/stock-movements'));
const openAllHistory = () => screen.getByRole('button', { name: 'View all stock history' });
const retained = (label: string) => mockButtons[label]!.at(-1)!;
const row = () => screen.findByRole('button', { name: /SYNTHETIC blue\. On hand/i });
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
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');

beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  appListeners.clear();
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
  Object.keys(mockButtons).forEach((key) => delete mockButtons[key]);
  mockSession = { ...mockSession, isPending: false, isRefetching: false, error: null };
  mockSessionListeners.clear();
  mockSelection = createWorkspaceSelectionProof();
  root = createRootSessionProofFixture(() => mockSession);
  withRoot = true;
  mockMonitor = undefined;
  requests = [];
  nextStock = undefined;
  nextHistory = undefined;
  query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client = makeClient({ usesBrowserCookies: false, getCookie: () => 'synthetic=current' });
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  onlineManager.setOnline(true);
  const wide = { width: 1280, height: 800, scale: 1, fontScale: 1 };
  Dimensions.set({ window: wide, screen: wide });
  commit();
});
afterEach(() => {
  mockMonitor?.stop();
  mockMonitor = undefined;
  query.clear();
  onlineManager.setOnline(true);
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
  jest.restoreAllMocks();
  appListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

it('does not read stock without an actual canonical root proof', async () => {
  native('ios');
  withRoot = false;
  await open();
  await act(async () => {
    await Promise.resolve();
  });
  expect(requests).toEqual([]);
  expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
});
it('does not infer native connectivity from the default online manager', async () => {
  await open();
  await act(async () => {
    await Promise.resolve();
  });
  expect(requests).toEqual([]);
  expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
});
it.each(['ios', 'android'] as const)(
  'admits exact native stock and history on %s, retiring old focus and connection callbacks',
  async (os) => {
    const connection = native(os);
    await open();
    await row();
    const old = retained('View all stock history');
    await act(async () => {
      blurRoute();
      focusRoute();
      old();
    });
    expect(historyReads()).toEqual([]);
    await row();
    expect(stockReads()).toHaveLength(2);
    const beforeOffline = retained('View all stock history');
    await act(async () => {
      connection.publish(offline);
      beforeOffline();
    });
    expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
    expect(historyReads()).toEqual([]);
    await waitFor(() =>
      expect(
        query
          .getQueryCache()
          .getAll()
          .every(({ state }) => state.data === undefined)
      ).toBe(true)
    );
    await act(async () => {
      connection.publish(online);
      beforeOffline();
    });
    await row();
    expect(stockReads()).toHaveLength(3);
    await fireEvent.press(openAllHistory());
    expect(await screen.findByText('On hand change: -2')).toBeOnTheScreen();
    expect(historyReads()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    expect(
      requests.every(
        ({ method, cache, cookie }) =>
          method === 'GET' && cache === 'no-store' && cookie === 'synthetic=current'
      )
    ).toBe(true);
  }
);

it('retires the held native stock credential before any dispatch during a focus round trip', async () => {
  let releaseOld!: (value: string) => void;
  let releaseNew!: (value: string) => void;
  const getCookie = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseOld = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseNew = resolve;
        })
    );
  native('android', getCookie);
  await open();
  await waitFor(() => expect(releaseOld).toBeDefined());
  expect(requests).toEqual([]);
  await act(async () => {
    blurRoute();
    focusRoute();
  });
  await act(async () => releaseOld('synthetic=retired'));
  expect(requests).toEqual([]);
  await waitFor(() => expect(releaseNew).toBeDefined());
  await act(async () => releaseNew('synthetic=fresh'));
  await row();
  expect(stockReads()).toHaveLength(1);
  expect(stockReads()[0]?.cookie).toBe('synthetic=fresh');
});

it('retires a held native stock credential and a retained view across app background/foreground ABA', async () => {
  let releaseOld!: (value: string) => void;
  let releaseNew!: (value: string) => void;
  const getCookie = jest
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseOld = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseNew = resolve;
        })
    );
  native('ios', getCookie);
  await open();
  await waitFor(() => expect(releaseOld).toBeDefined());
  await act(async () => {
    publishAppState('background');
    publishAppState('active');
    releaseOld('synthetic=retired');
  });
  expect(requests).toEqual([]);
  await waitFor(() => expect(releaseNew).toBeDefined());
  await act(async () => releaseNew('synthetic=current'));
  await row();
  const old = retained('View all stock history');
  await act(async () => {
    publishAppState('background');
    old();
  });
  expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
  expect(historyReads()).toEqual([]);
});

it('retires the held native history credential immediately when valid dates are accepted', async () => {
  let releaseOld!: (value: string) => void;
  let releaseNew!: (value: string) => void;
  const getCookie = jest
    .fn()
    .mockReturnValueOnce('synthetic=stock')
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseOld = resolve;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          releaseNew = resolve;
        })
    );
  native('android', getCookie);
  await open();
  await row();
  await fireEvent.press(openAllHistory());
  await waitFor(() => expect(releaseOld).toBeDefined());
  await fireEvent.changeText(screen.getByLabelText('From date (UTC)'), '2026-12-01');
  await fireEvent.changeText(screen.getByLabelText('To date (UTC)'), '2026-12-31');
  const apply = retained('Apply dates');
  await act(async () => {
    apply();
    releaseOld('synthetic=retired');
    // Let held SDK credentials settle while React has not yet committed the new date window.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(historyReads()).toEqual([]);
  });
  expect(historyReads()).toEqual([]);
  await waitFor(() => expect(releaseNew).toBeDefined());
  await act(async () => releaseNew('synthetic=fresh'));
  await screen.findByText('On hand change: -2');
  expect(historyReads()).toHaveLength(1);
  const request = historyReads()[0]!;
  expect(request.cookie).toBe('synthetic=fresh');
  expect(Object.fromEntries(new URLSearchParams(request.query))).toMatchObject({
    from: '2026-12-01T00:00:00.000Z',
    to: '2027-01-01T00:00:00.000Z',
  });
});

it('retires old refresh and date callbacks synchronously when an accepted date window changes', async () => {
  native('ios');
  await open();
  await row();
  await fireEvent.press(openAllHistory());
  await screen.findByText('On hand change: -2');
  await fireEvent.changeText(screen.getByLabelText('From date (UTC)'), '2026-12-01');
  const oldRefresh = retained('Refresh history');
  const apply = retained('Apply dates');
  await act(async () => {
    apply();
    oldRefresh();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(historyReads()).toHaveLength(1);
  });
  await screen.findByText('On hand change: -2');
  expect(historyReads()).toHaveLength(2);
  expect(new URLSearchParams(historyReads()[1]!.query).get('from')).toBe(
    '2026-12-01T00:00:00.000Z'
  );
  await act(async () => oldRefresh());
  expect(historyReads()).toHaveLength(2);
});

it('rejects old stock/history navigation after a same-tick view change', async () => {
  native('ios');
  await open();
  await row();
  const oldStock = retained('View all stock history');
  await act(async () => {
    oldStock();
    oldStock();
  });
  await screen.findByText('On hand change: -2');
  expect(historyReads()).toHaveLength(1);
  const back = retained('Back to inventory');
  await act(async () => {
    back();
    oldStock();
  });
  await row();
  expect(historyReads()).toHaveLength(1);
  await fireEvent.press(openAllHistory());
  await screen.findByText('On hand change: -2');
  await act(async () => back());
  expect(screen.getByText('On hand change: -2')).toBeOnTheScreen();
  expect(historyReads()).toHaveLength(2);
});

it('drops a retired private history response before decode, and latches only real late refusals for the same scope', async () => {
  const connection = native('android');
  await open();
  await row();
  let release!: (response: Response) => void;
  nextHistory = () =>
    new Promise<Response>((resolve) => {
      release = resolve;
    });
  await fireEvent.press(openAllHistory());
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => {
    connection.publish(offline);
    connection.publish(online);
  });
  const retired = history();
  const decode = jest.spyOn(retired, 'json');
  await act(async () => release(retired));
  expect(decode).not.toHaveBeenCalled();
  await row();
  expect(screen.queryByText('On hand change: -2')).toBeNull();
  nextHistory = () =>
    new Promise<Response>((resolve) => {
      release = resolve;
    });
  await fireEvent.press(openAllHistory());
  await waitFor(() => expect(historyReads()).toHaveLength(2));
  await act(async () => {
    connection.publish(offline);
    connection.publish(online);
    release(rejected());
  });
  expect(
    await screen.findByText('You do not have access to inventory in this workspace.')
  ).toBeOnTheScreen();
  const count = requests.length;
  await act(async () => {
    connection.publish(offline);
    connection.publish(online);
  });
  expect(requests).toHaveLength(count);
});

it('retires private stock during actual root and selection readiness gaps', async () => {
  native('ios');
  await open();
  await row();
  const old = retained('View all stock history');
  await act(async () => {
    mockSession = { ...mockSession, isRefetching: true };
    signalSession();
    old();
  });
  expect(historyReads()).toEqual([]);
  expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
  await act(async () => {
    mockSession = { ...mockSession, isRefetching: false };
    signalSession();
  });
  await row();
  const next = retained('View all stock history');
  await act(async () => {
    mockSelection.retire();
    next();
  });
  expect(screen.queryByText('SYNTHETIC shirt')).toBeNull();
  expect(historyReads()).toEqual([]);
  await act(async () => commit());
  await row();
  expect(stockReads()).toHaveLength(3);
});
