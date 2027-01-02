import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { type ComponentProps, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import {
  TEST_CUSTOMER_ID,
  TEST_DETAIL,
  TEST_LIST_PAGE,
  TEST_OTHER_CUSTOMER_ID,
} from '../utils/customerFixtures';
import { blurRoute, focusRoute, resetRouterMock } from '../utils/customerRouterMock';
import { TEST_OTHER_DETAIL } from '../utils/customerRecentOrderFixtures';
import { buildWindow } from '../utils/quickEditFixtures';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { createMirroredSessionAtom } from '../utils/selectionAuthority';

let mockMonitor: ConnectivityMonitor | undefined;
let mockGetCookie: () => Promise<string> | string;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));
let mockRetainedRefresh: (() => void) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.label === 'Refresh') {
        mockRetainedRefresh = () => {
          props.onPress?.({} as Parameters<NonNullable<typeof props.onPress>>[0]);
        };
      }
      return jest
        .requireActual<typeof import('react')>('react')
        .createElement(actual.Button, props);
    },
  };
});
jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/lib/apiUrl', () => ({ resolveApiUrl: () => 'https://example.invalid' }));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    getCookie: () => mockGetCookie(),
    get $store() {
      return { atoms: { session: mockAtom.atom } };
    },
  },
}));

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const TAG = '44444444-4444-4444-8444-444444444444';
const NOTE = '55555555-5555-4555-8555-555555555555';
const SESSION = 'TEST-ONLY session';
const PERMISSIONS: Permission[] = [
  'inbox.read',
  'customers.write',
  'orders.read',
  'customers.erase',
];
const FIRST = { name: 'View TEST-ONLY Asha Buyer' };
const SECOND = { name: 'View TEST-ONLY Ravi Buyer' };
const BASE = `/api/workspaces/${WORKSPACE}`;
const PRIVATE = { 'Cache-Control': 'private, no-store' };
let mockSession = {
  data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
  isPending: false,
  isRefetching: false,
};
const mockAtom = createMirroredSessionAtom(() => mockSession);
let mockWorkspace = { id: WORKSPACE, permissions: PERMISSIONS };
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;

type Call = {
  path: string;
  method: string;
  headers: Headers;
  body?: unknown;
  cache?: RequestCache;
};
let calls: Call[];
let client: ApiClient;
let queryClient: QueryClient;
let root: ReturnType<typeof createRootSessionProofFixture>;
let noteAnswer: (customerId: string) => Promise<Response>;
let platformReplacement: jest.ReplaceProperty<typeof Platform.OS>;
let capabilityMember: string;
let assignedCursor: string | null;
let profileAnswer: ((customerId: string) => Promise<Response>) | null;

/** Exercises the real application's browser connection proof, not a feature prop override. */
function setBrowserOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
  onlineManager.setOnline(online);
}

/** A real response held by the synthetic transport, independent of rendered component lifetime. */
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The actual staged notes shape, without historical author identity. */
function notes(customerId: string, body: string) {
  return Response.json(
    {
      workspaceId: WORKSPACE,
      customerId,
      memberId: MEMBER,
      items: [
        {
          id: NOTE,
          body,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
        },
      ],
      nextCursor: null,
    },
    { headers: PRIVATE }
  );
}

/** Real typed clients call the same synthetic wire as the existing directory and actor-bound features. */
async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  );
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const headers = new Headers(init?.headers);
  calls.push({
    path: url.pathname,
    method,
    headers,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    cache: init?.cache,
  });
  if (url.pathname === `${BASE}/customers/search`)
    return Response.json(TEST_LIST_PAGE, { headers: PRIVATE });
  if (url.pathname === `${BASE}/customers/${TEST_CUSTOMER_ID}`)
    return Response.json(TEST_DETAIL, { headers: PRIVATE });
  if (url.pathname === `${BASE}/customers/${TEST_OTHER_CUSTOMER_ID}`)
    return Response.json(TEST_OTHER_DETAIL, { headers: PRIVATE });
  const erasure =
    /^\/api\/workspaces\/[^/]+\/customer-privacy\/([^/]+)\/erasure-impact(?:\/actor-bound)?$/.exec(
      url.pathname
    );
  if (erasure) return erasureResponse(erasure[1]!);
  if (url.pathname === `${BASE}/write-capabilities`)
    return Response.json(
      {
        workspaceId: WORKSPACE,
        memberId: capabilityMember,
        currency: 'INR',
        permissions: mockWorkspace.permissions,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      },
      { headers: PRIVATE }
    );
  const match = /^\/api\/workspaces\/[^/]+\/inbox\/customers\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!match) throw new Error('Unexpected test request');
  const [, customerId, action] = match;
  const actor = { workspaceId: WORKSPACE, memberId: MEMBER, userId: USER };
  if (action === 'profile/actor-bound' && profileAnswer) return profileAnswer(customerId!);
  if (action === 'profile/actor-bound')
    return Response.json(
      {
        ...actor,
        customerId,
        version: 4,
        displayName:
          customerId === TEST_CUSTOMER_ID ? TEST_DETAIL.displayName : TEST_OTHER_DETAIL.displayName,
        locationLabel:
          customerId === TEST_CUSTOMER_ID ? 'TEST-ONLY Asha location' : 'TEST-ONLY Ravi location',
      },
      { headers: PRIVATE }
    );
  if (action === 'tags' && method === 'GET')
    return Response.json(
      {
        actor,
        customerId,
        customerVersion: 4,
        items: url.searchParams.has('cursor')
          ? [{ id: NOTE, name: 'TEST-ONLY next assigned tag' }]
          : [{ id: TAG, name: 'TEST-ONLY assigned tag' }],
        nextCursor: url.searchParams.has('cursor') ? null : assignedCursor,
      },
      { headers: PRIVATE }
    );
  if (action === 'notes/actor-bound') return noteAnswer(customerId!);
  throw new Error('Unexpected customer feature request');
}

function Providers({ children }: PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          {withRoot ? <root.Wrapper>{children}</root.Wrapper> : children}
        </ThemeModeProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const physicalAppListeners = new Set<(status: AppStateStatus) => void>();

let publishNetwork: (reading: ConnectivityReading) => void;
let rootCookie: () => string | Promise<string>;
let withRoot = true;
let erasureResponse: (customerId: string) => Response | Promise<Response>;
const webListeners = new Map<string, Set<() => void>>();
let webVisible = true;
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalWindowAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener');
const originalWindowRemove = Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener');
function addEventListener(type: string, listener: () => void) {
  let set = webListeners.get(type);
  if (!set) webListeners.set(type, (set = new Set()));
  set.add(listener);
}
function removeEventListener(type: string, listener: () => void) {
  webListeners.get(type)?.delete(listener);
}
function webVisibility(visible: boolean) {
  webVisible = visible;
  for (const listener of [...(webListeners.get('visibilitychange') ?? [])]) listener();
}
function resetProperty(object: object, key: string, descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(object, key, descriptor);
  else Reflect.deleteProperty(object, key);
}
function counts(orders: number) {
  return Response.json({
    counts: {
      orders,
      shippingSnapshots: orders,
      orderNotes: 0,
      internalNotes: 0,
      orderLineSnapshots: orders,
      paymentEntries: orders,
      paymentReferences: 0,
    },
    orderHistoryBlocksErasure: orders > 0,
    execution: 'not_supported',
    financialRetentionPolicy: 'unresolved',
  });
}
function notifySession() {
  mockAtom.notify();
  root.notify();
}
function commit() {
  mockSelection.commit(WORKSPACE, [...mockWorkspace.permissions].sort().join(','), {
    client,
    userId: USER,
    sessionId: mockSession.data.session.id,
  });
}
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
const oldWindow = Dimensions.get('window');
const oldScreen = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  withRoot = true;
  webVisible = true;
  webListeners.clear();
  const documentDouble = {
    get visibilityState() {
      return webVisible ? 'visible' : 'hidden';
    },
    hasFocus: () => webVisible,
    activeElement: null,
    contains: () => true,
    addEventListener,
    removeEventListener,
    body: { style: {} },
    documentElement: { dataset: {} },
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentDouble });
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value: addEventListener,
  });
  Object.defineProperty(globalThis, 'removeEventListener', {
    configurable: true,
    value: removeEventListener,
  });
  rootCookie = () => 'session=TEST-ONLY root';
  erasureResponse = (customerId) => counts(customerId === TEST_CUSTOMER_ID ? 2 : 1);
  mockMonitor = undefined;
  mockGetCookie = async () => 'session=TEST-ONLY';
  physicalAppListeners.clear();
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    const callback = listener as (status: AppStateStatus) => void;
    physicalAppListeners.add(callback);
    return { remove: () => physicalAppListeners.delete(callback) };
  });
  calls = [];
  mockSession = {
    data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
    isPending: false,
    isRefetching: false,
  };
  mockWorkspace = { id: WORKSPACE, permissions: PERMISSIONS };
  client = createApiClient('https://example.invalid', { fetch: serve });
  // Isolate the explicit foreground lease from TanStack’s independent profile automatic refetch.
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  mockSelection = createWorkspaceSelectionProof();
  mockSelection.commit(WORKSPACE, [...PERMISSIONS].sort().join(','), {
    client,
    userId: USER,
    sessionId: SESSION,
  });
  root = createRootSessionProofFixture(() => mockSession);
  platformReplacement = jest.replaceProperty(Platform, 'OS', 'web');
  setBrowserOnline(true);
  capabilityMember = MEMBER;
  assignedCursor = null;
  profileAnswer = null;
  mockRetainedRefresh = undefined;
  noteAnswer = async (customerId) => notes(customerId, 'TEST-ONLY note');
  jest.spyOn(globalThis, 'fetch').mockImplementation(serve);
});
afterEach(() => {
  resetProperty(globalThis, 'document', originalDocument);
  resetProperty(globalThis, 'addEventListener', originalWindowAdd);
  resetProperty(globalThis, 'removeEventListener', originalWindowRemove);
  mockMonitor?.stop();
  mockMonitor = undefined;
  physicalAppListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
  jest.restoreAllMocks();
  if (originalOnline) Object.defineProperty(navigator, 'onLine', originalOnline);
  else Reflect.deleteProperty(navigator, 'onLine');
  onlineManager.setOnline(true);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: oldWindow, screen: oldScreen }));

/** Opens the current customer from the actual mounted route, not an isolated feature panel. */
async function open(width = 390) {
  Dimensions.set(buildWindow(width));
  const view = await render(<CustomersRoute />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', FIRST));
  return view;
}

const erasureCalls = () => calls.filter(({ path }) => path.includes('/customer-privacy/'));
const review = () => screen.findByTestId('erasure-impact-review');
const shown = () => screen.queryByTestId('erasure-impact-count-orders');
function native(os: 'ios' | 'android') {
  platformReplacement.replaceValue(os);
  client = createApiClient('https://example.invalid', {
    fetch: serve,
    auth: { usesBrowserCookies: false, getCookie: () => rootCookie() },
  });
  commit();
  mockMonitor = createConnectivityMonitor({
    fetch: async () => ({ isConnected: true, isServiceReachable: true }),
    subscribe(listener) {
      publishNetwork = listener;
      return () => undefined;
    },
  });
  mockMonitor.start('active');
}
function appState(status: AppStateStatus) {
  AppState.currentState = status;
  physicalAppListeners.forEach((listener) => listener(status));
}
const cached = () => queryClient.getQueriesData({ queryKey: ['customer-privacy'] });
function denied(status: number) {
  return Response.json({ error: { code: 'forbidden', message: 'PRIVATE-CANARY' } }, { status });
}
it.each(['web', 'ios', 'android'] as const)(
  'uses actual actor-bound counts-only read on %s',
  async (os) => {
    if (os !== 'web') native(os);
    await open();
    expect(await review()).toBeOnTheScreen();
    expect(shown()).toHaveTextContent('2');
    expect(screen.getByTestId('erasure-impact-not-supported')).toBeOnTheScreen();
    expect(screen.getByTestId('erasure-impact-retention')).toBeOnTheScreen();
    expect(erasureCalls()).toHaveLength(1);
    expect(erasureCalls()[0]).toMatchObject({
      method: 'POST',
      path: `${BASE}/customer-privacy/${TEST_CUSTOMER_ID}/erasure-impact/actor-bound`,
      body: { expectedMemberId: MEMBER },
      cache: 'no-store',
    });
    if (os !== 'web')
      expect(erasureCalls()[0]?.headers.get('Cookie')).toBe('session=TEST-ONLY root');
    expect(calls.filter(({ path }) => path.endsWith('/write-capabilities'))).toHaveLength(1);
    expect(
      calls.every(
        ({ method, path }) =>
          method === 'GET' || path.endsWith('/actor-bound') || path.endsWith('/customers/search')
      )
    ).toBe(true);
  }
);
it.each(['root', 'selection', 'native', 'foreground', 'permission'] as const)(
  'reads no counts without exact %s proof',
  async (kind) => {
    if (kind === 'root') withRoot = false;
    if (kind === 'selection') mockSelection.commit(WORKSPACE, [...PERMISSIONS].sort().join(','));
    if (kind === 'native') platformReplacement.replaceValue('ios');
    if (kind === 'foreground') webVisibility(false);
    if (kind === 'permission') {
      mockWorkspace = {
        id: WORKSPACE,
        permissions: PERMISSIONS.filter((p) => p !== 'customers.erase'),
      };
      commit();
    }
    await open();
    await screen.findByLabelText('Total orders: 2');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(erasureCalls()).toHaveLength(0);
    expect(shown()).toBeNull();
    expect(cached()).toEqual([]);
  }
);
it('retains no counts or old Refresh across actual profile Back and held native cookie', async () => {
  native('ios');
  await open();
  await review();
  const refresh = mockRetainedRefresh!;
  let settle!: (value: string) => void;
  rootCookie = () =>
    new Promise((resolve) => {
      settle = resolve;
    });
  await act(async () => refresh());
  await waitFor(() => expect(settle).toBeDefined());
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    refresh();
    settle('session=retired');
  });
  expect(erasureCalls()).toHaveLength(1);
  expect(shown()).toBeNull();
  expect(cached()).toEqual([]);
});
it.each(['web', 'ios'] as const)(
  'retains no stale count after foreground ABA on %s',
  async (os) => {
    if (os === 'ios') native(os);
    const first = deferred();
    let n = 0;
    erasureResponse = () => (++n === 1 ? first.promise : counts(4));
    await open();
    await waitFor(() => expect(erasureCalls()).toHaveLength(1));
    const late = counts(99);
    const decode = jest.spyOn(late, 'json');
    await act(async () => {
      if (os === 'ios') {
        appState('background');
        appState('active');
      } else {
        webVisibility(false);
        webVisibility(true);
      }
      first.resolve(late);
    });
    await review();
    expect(shown()).toHaveTextContent('4');
    expect(erasureCalls()).toHaveLength(2);
    expect(decode).not.toHaveBeenCalled();
  }
);
it.each([401, 403, 404])(
  'latches actual same-actor late %i after profile replacement without raw body',
  async (status) => {
    const first = deferred();
    let n = 0;
    erasureResponse = () => (++n === 1 ? first.promise : counts(1));
    await open(1280);
    await waitFor(() => expect(erasureCalls()).toHaveLength(1));
    await fireEvent.press(screen.getByRole('button', SECOND));
    await review();
    const old = denied(status);
    const decode = jest.spyOn(old, 'json');
    await act(async () => first.resolve(old));
    expect(
      await screen.findByText('You do not have access to customers in this workspace.')
    ).toBeOnTheScreen();
    expect(shown()).toBeNull();
    expect(cached()).toEqual([]);
    expect(decode).not.toHaveBeenCalled();
  }
);
it.each([401, 403, 404])(
  'does not latch an old actual %i across settled actor ABA',
  async (status) => {
    const first = deferred();
    let n = 0;
    erasureResponse = () => (++n === 1 ? first.promise : counts(1));
    const view = await open(1280);
    await waitFor(() => expect(erasureCalls()).toHaveLength(1));
    const old = denied(status);
    const decode = jest.spyOn(old, 'json');
    await act(async () => {
      mockSession = {
        ...mockSession,
        data: { ...mockSession.data, session: { id: 'new session', userId: USER } },
      };
      notifySession();
      mockSession = {
        ...mockSession,
        data: { ...mockSession.data, session: { id: SESSION, userId: USER } },
      };
      notifySession();
      commit();
      first.resolve(old);
    });
    await view.rerender(<CustomersRoute />);
    await fireEvent.press(await screen.findByRole('button', FIRST));
    await review();
    expect(shown()).toHaveTextContent('1');
    expect(decode).not.toHaveBeenCalled();
    expect(screen.queryByText('PRIVATE-CANARY')).toBeNull();
  }
);

it.each(['focus', 'network'] as const)(
  'retires old actual counts and held response across %s ABA',
  async (kind) => {
    native('android');
    const first = deferred();
    let n = 0;
    erasureResponse = () => (++n === 1 ? first.promise : counts(4));
    await open();
    await waitFor(() => expect(erasureCalls()).toHaveLength(1));
    const old = counts(99);
    const decode = jest.spyOn(old, 'json');
    await act(async () => {
      if (kind === 'focus') {
        blurRoute();
        focusRoute();
      } else {
        publishNetwork({ isConnected: false, isServiceReachable: false });
        publishNetwork({ isConnected: true, isServiceReachable: true });
      }
      first.resolve(old);
    });
    await review();
    expect(shown()).toHaveTextContent('4');
    expect(erasureCalls()).toHaveLength(2);
    expect(decode).not.toHaveBeenCalled();
  }
);
it.each([401, 403, 404])(
  'does not latch an old actual %i across committed selection ABA',
  async (status) => {
    const first = deferred();
    let n = 0;
    erasureResponse = () => (++n === 1 ? first.promise : counts(4));
    await open();
    await waitFor(() => expect(erasureCalls()).toHaveLength(1));
    const old = denied(status);
    const decode = jest.spyOn(old, 'json');
    await act(async () => {
      mockSelection.commit(
        '77777777-7777-4777-8777-777777777777',
        [...PERMISSIONS].sort().join(','),
        { client, userId: USER, sessionId: SESSION }
      );
      commit();
      first.resolve(old);
    });
    await review();
    expect(shown()).toHaveTextContent('4');
    expect(decode).not.toHaveBeenCalled();
    expect(erasureCalls()).toHaveLength(2);
  }
);

it.each(['web', 'android'] as const)(
  'purges visible counts and exact private cache while physically backgrounded on %s',
  async (os) => {
    if (os === 'android') native(os);
    await open();
    await review();
    const retained = mockRetainedRefresh!;
    await act(async () => {
      if (os === 'android') appState('background');
      else webVisibility(false);
      retained();
    });
    expect(shown()).toBeNull();
    expect(cached()).toEqual([]);
    expect(erasureCalls()).toHaveLength(1);
    await act(async () => {
      if (os === 'android') appState('active');
      else webVisibility(true);
    });
    await review();
    expect(shown()).toHaveTextContent('2');
    expect(erasureCalls()).toHaveLength(2);
  }
);
it('latches genuine same-auth refusal through a temporary root/selection readiness gap without private decode', async () => {
  const first = deferred();
  erasureResponse = () => first.promise;
  await open();
  await waitFor(() => expect(erasureCalls()).toHaveLength(1));
  const old = denied(403);
  const decode = jest.spyOn(old, 'json');
  await act(async () => {
    mockSession = { ...mockSession, isRefetching: true };
    notifySession();
    mockSelection.retire();
    first.resolve(old);
  });
  await act(async () => {
    mockSession = { ...mockSession, isRefetching: false };
    notifySession();
    commit();
  });
  expect(
    await screen.findByText('You do not have access to customers in this workspace.')
  ).toBeOnTheScreen();
  expect(shown()).toBeNull();
  expect(cached()).toEqual([]);
  expect(erasureCalls()).toHaveLength(1);
  expect(decode).not.toHaveBeenCalled();
});
