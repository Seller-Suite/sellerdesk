import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { StrictMode, useLayoutEffect, type ComponentProps, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';
import { StagedCustomerDirectoryRoute } from '@/customers/stagedCustomerDirectoryRoute';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import {
  TEST_CUSTOMER_ID,
  TEST_DETAIL,
  TEST_LIST_PAGE,
  TEST_OTHER_CUSTOMER_ID,
} from '../utils/customerFixtures';
import { blurRoute, focusRoute, resetRouterMock, routerPush } from '../utils/customerRouterMock';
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
let mockRetainedMore: (() => void) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.label === 'More assigned tags') {
        mockRetainedMore = () => {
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
const PERMISSIONS: Permission[] = ['inbox.read', 'customers.write', 'orders.read'];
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
let profileVersion: number;
let profileDisplayName: string;
let addedTag: boolean;
let writeReplyLost: boolean;
let listAnswer: (() => Promise<Response>) | null;
let suggestionsAnswer: (() => Promise<Response>) | null;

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
  if (url.pathname === `${BASE}/customers/search` && listAnswer) return listAnswer();
  if (url.pathname === `${BASE}/customers/search`)
    return Response.json(
      {
        ...TEST_LIST_PAGE,
        items: TEST_LIST_PAGE.items.map((item) =>
          item.customerId === TEST_CUSTOMER_ID ? { ...item, displayName: profileDisplayName } : item
        ),
      },
      { headers: PRIVATE }
    );
  if (url.pathname === `${BASE}/customers/${TEST_CUSTOMER_ID}`)
    return Response.json({ ...TEST_DETAIL, displayName: profileDisplayName }, { headers: PRIVATE });
  if (url.pathname === `${BASE}/customers/${TEST_OTHER_CUSTOMER_ID}`)
    return Response.json(TEST_OTHER_DETAIL, { headers: PRIVATE });
  if (url.pathname === `${BASE}/write-capabilities`)
    return Response.json(
      {
        workspaceId: WORKSPACE,
        memberId: capabilityMember,
        currency: 'INR',
        permissions: PERMISSIONS,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      },
      { headers: PRIVATE }
    );
  const actor = { workspaceId: WORKSPACE, memberId: MEMBER, userId: USER };
  if (url.pathname === `${BASE}/inbox/customer-tags` && suggestionsAnswer)
    return suggestionsAnswer();
  if (url.pathname === `${BASE}/inbox/customer-tags`)
    return Response.json({
      actor,
      items: [{ id: NOTE, name: 'TEST-ONLY suggested tag' }],
      nextCursor: null,
    });
  if (url.pathname === `${BASE}/inbox/customers/${TEST_CUSTOMER_ID}` && method === 'PATCH') {
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      displayName: 'TEST-ONLY edited buyer',
      expectedMemberId: MEMBER,
      expectedUserId: USER,
      expectedVersion: profileVersion,
    });
    profileDisplayName = body.displayName;
    profileVersion += 1;
    if (writeReplyLost) throw new Error('Synthetic response loss after commit');
    return Response.json(
      {
        ...actor,
        customerId: TEST_CUSTOMER_ID,
        version: profileVersion,
        displayName: profileDisplayName,
        locationLabel: 'TEST-ONLY Asha location',
      },
      { headers: PRIVATE }
    );
  }
  if (url.pathname === `${BASE}/inbox/customers/${TEST_CUSTOMER_ID}/tags` && method === 'POST') {
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedCustomerVersion: profileVersion,
      tag: { kind: 'existing', tagId: NOTE },
    });
    profileVersion += 1;
    addedTag = true;
    return Response.json(
      {
        actor,
        customerId: TEST_CUSTOMER_ID,
        customerVersion: profileVersion,
        tag: { id: NOTE, name: 'TEST-ONLY suggested tag' },
        state: 'linked',
        changed: true,
      },
      { headers: PRIVATE }
    );
  }
  if (
    url.pathname === `${BASE}/inbox/customers/${TEST_CUSTOMER_ID}/tags/${NOTE}` &&
    method === 'DELETE'
  ) {
    expect(JSON.parse(String(init?.body))).toEqual({ expectedCustomerVersion: profileVersion });
    expect(headers.get('X-Expected-Member-Id')).toBe(MEMBER);
    expect(headers.get('X-Expected-User-Id')).toBe(USER);
    expect(addedTag).toBe(true);
    profileVersion += 1;
    addedTag = false;
    return Response.json(
      {
        actor,
        customerId: TEST_CUSTOMER_ID,
        customerVersion: profileVersion,
        tag: { id: NOTE, name: 'TEST-ONLY suggested tag' },
        state: 'unlinked',
        changed: true,
      },
      { headers: PRIVATE }
    );
  }
  const match = /^\/api\/workspaces\/[^/]+\/inbox\/customers\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!match) throw new Error('Unexpected test request');
  const [, customerId, action] = match;
  if (action === 'profile/actor-bound' && profileAnswer) return profileAnswer(customerId!);
  if (action === 'profile/actor-bound')
    return Response.json(
      {
        ...actor,
        customerId,
        version: profileVersion,
        displayName:
          customerId === TEST_CUSTOMER_ID ? profileDisplayName : TEST_OTHER_DETAIL.displayName,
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
        customerVersion: profileVersion,
        items: url.searchParams.has('cursor')
          ? [{ id: NOTE, name: 'TEST-ONLY next assigned tag' }]
          : [
              { id: TAG, name: 'TEST-ONLY assigned tag' },
              ...(addedTag ? [{ id: NOTE, name: 'TEST-ONLY suggested tag' }] : []),
            ],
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
          <root.Wrapper>{children}</root.Wrapper>
        </ThemeModeProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const physicalAppListeners = new Set<(status: AppStateStatus) => void>();
let publishNetwork: (reading: ConnectivityReading) => void;
const originalOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
const oldWindow = Dimensions.get('window');
const oldScreen = Dimensions.get('screen');
beforeEach(() => {
  resetRouterMock();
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
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  profileVersion = 4;
  profileDisplayName = TEST_DETAIL.displayName;
  addedTag = false;
  writeReplyLost = false;
  listAnswer = null;
  suggestionsAnswer = null;
  mockRetainedMore = undefined;
  noteAnswer = async (customerId) => notes(customerId, 'TEST-ONLY note');
  jest.spyOn(globalThis, 'fetch').mockImplementation(serve);
});
afterEach(() => {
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

const featureCalls = () => calls.filter((call) => call.path.includes('/inbox/customers/'));

describe.each([390, 1280])('mounted read-only customer features at width %i', (width) => {
  it('shows location, assigned tags, notes and recent orders from exact actor-bound reads without writes', async () => {
    await open(width);
    expect(await screen.findByLabelText('Location: TEST-ONLY Asha location')).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY assigned tag')).toBeOnTheScreen();
    expect(await screen.findByText('TEST-ONLY note')).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: /^Open order ORD-001001/ })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Display name')).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Save customer|Add tag|Remove tag|Create note/ })
    ).toBeNull();
    expect(calls.some((call) => call.path.endsWith('/customer-tags'))).toBe(false);
    expect(
      calls
        .filter((call) => call.method !== 'GET')
        .map(({ method, path }) => [method, path])
        .sort()
    ).toEqual(
      [
        ['POST', `${BASE}/customers/search`],
        ['POST', `${BASE}/inbox/customers/${TEST_CUSTOMER_ID}/notes/actor-bound`],
        ['POST', `${BASE}/inbox/customers/${TEST_CUSTOMER_ID}/profile/actor-bound`],
      ].sort()
    );
    expect(featureCalls()).toHaveLength(3);
    for (const call of featureCalls()) {
      expect(call.cache).toBe('no-store');
      if (call.path.endsWith('/tags')) {
        expect(call.method).toBe('GET');
        expect(call.headers.get('X-Expected-Member-Id')).toBe(MEMBER);
        expect(call.headers.get('X-Expected-User-Id')).toBe(USER);
      } else {
        expect(call.method).toBe('POST');
        expect(call.body).toMatchObject({ expectedMemberId: MEMBER, expectedUserId: USER });
      }
    }
  });
});

it('does not read the added features with an unknown connection', async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  await open();
  expect(
    await screen.findByText('Additional customer details require a verified connection.')
  ).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(0);
  expect(calls.some((call) => call.path.endsWith('/write-capabilities'))).toBe(false);
});

it('retires the exact profile on focus loss and opens fresh after returning from its existing recent order route', async () => {
  await open(1280);
  await screen.findByText('TEST-ONLY note');
  expect(featureCalls()).toHaveLength(3);
  await fireEvent.press(screen.getByRole('link', { name: /^Open order ORD-001001/ }));
  expect(routerPush).toHaveBeenCalledWith({
    pathname: '/orders/[orderId]',
    params: { orderId: TEST_DETAIL.orders!.recent[0]!.orderId },
  });
  await act(async () => blurRoute());
  expect(screen.queryByText('TEST-ONLY note')).toBeNull();
  await act(async () => focusRoute());
  expect(await screen.findByText('TEST-ONLY note')).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(6);
});

it('discards a retired feature response across a same-act connection ABA and reads fresh', async () => {
  const first = deferred();
  let reads = 0;
  noteAnswer = async (customerId) =>
    ++reads === 1 ? first.promise : notes(customerId, 'TEST-ONLY fresh note');
  await open();
  await waitFor(() => expect(reads).toBe(1));
  await act(async () => {
    setBrowserOnline(false);
    setBrowserOnline(true);
  });
  expect(await screen.findByText('TEST-ONLY fresh note')).toBeOnTheScreen();
  await act(async () => first.resolve(notes(TEST_CUSTOMER_ID, 'TEST-ONLY late retired note')));
  expect(screen.queryByText('TEST-ONLY late retired note')).toBeNull();
  expect(reads).toBe(2);
});

it('latches a genuine late refusal from a previous profile for the original directory visit', async () => {
  const first = deferred();
  let reads = 0;
  noteAnswer = async (customerId) =>
    ++reads === 1 ? first.promise : notes(customerId, 'TEST-ONLY other note');
  await open(1280);
  await waitFor(() => expect(reads).toBe(1));
  await fireEvent.press(screen.getByRole('button', SECOND));
  expect(await screen.findByText('TEST-ONLY other note')).toBeOnTheScreen();
  await act(async () =>
    first.resolve(
      Response.json(
        { error: { code: 'forbidden', message: 'TEST-ONLY refused' } },
        { status: 403, headers: PRIVATE }
      )
    )
  );
  expect(
    await screen.findByText('You do not have access to customers in this workspace.')
  ).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY other note')).toBeNull();
  expect(screen.queryByRole('button', FIRST)).toBeNull();
});

it('preserves the native directory and recent orders without inferring a feature connection', async () => {
  platformReplacement.replaceValue('ios');
  await open();
  expect(await screen.findByLabelText('Total orders: 2')).toBeOnTheScreen();
  expect(screen.getByText('TEST-VIP')).toBeOnTheScreen();
  expect(screen.getByRole('link', { name: /^Open order ORD-001001/ })).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(0);
  expect(calls.some((call) => call.path.endsWith('/write-capabilities'))).toBe(false);
});

async function native(os: 'ios' | 'android') {
  platformReplacement.replaceValue(os);
  mockMonitor = createConnectivityMonitor({
    fetch: () => Promise.resolve({ isConnected: true, isServiceReachable: true }),
    subscribe(listener) {
      publishNetwork = listener;
      return () => undefined;
    },
  });
  mockMonitor.start('active');
  await waitFor(() => expect(mockMonitor?.proof.getSnapshot()).not.toBeNull());
}
function appState(status: AppStateStatus) {
  AppState.currentState = status;
  physicalAppListeners.forEach((listener) => listener(status));
}

it.each(['ios', 'android'] as const)(
  'admits only actor-bound native customer feature reads with a real positive monitor on %s',
  async (os) => {
    await native(os);
    await open();
    expect(await screen.findByLabelText('Location: TEST-ONLY Asha location')).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY assigned tag')).toBeOnTheScreen();
    expect(await screen.findByText('TEST-ONLY note')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-VIP')).toBeNull();
    expect(screen.queryByLabelText('Display name')).toBeNull();
    expect(featureCalls()).toHaveLength(3);
    expect(calls.filter((call) => call.path.endsWith('/write-capabilities'))).toHaveLength(1);
    expect(calls.some((call) => call.path.endsWith('/customer-tags'))).toBe(false);
    for (const call of featureCalls()) {
      expect(call.headers.get('Cookie')).toBe('session=TEST-ONLY');
      expect(call.cache).toBe('no-store');
      if (call.path.endsWith('/tags')) {
        expect(call.method).toBe('GET');
        expect(call.headers.get('X-Expected-Member-Id')).toBe(MEMBER);
        expect(call.headers.get('X-Expected-User-Id')).toBe(USER);
      } else {
        expect(call.method).toBe('POST');
        expect(call.body).toEqual(
          expect.objectContaining({ expectedMemberId: MEMBER, expectedUserId: USER })
        );
      }
    }
    expect(
      calls.every(
        (call) =>
          call.method === 'GET' ||
          call.path.endsWith('/actor-bound') ||
          call.path.endsWith('/customers/search')
      )
    ).toBe(true);
  }
);

it('does not infer a foreground opening from a positive native monitor while the actual app state is inactive', async () => {
  await native('ios');
  appState('inactive');
  await open();
  expect(
    await screen.findByText('Additional customer details require a verified connection.')
  ).toBeOnTheScreen();
  expect(screen.getByText('TEST-VIP')).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(0);
  expect(calls.some((call) => call.path.endsWith('/write-capabilities'))).toBe(false);
});

it('retires held native page credentials and old feature callbacks on physical connection loss and recovers exact reads', async () => {
  await native('android');
  assignedCursor = 'next-page';
  await open();
  await screen.findByText('TEST-ONLY note');
  const old = mockRetainedMore;
  expect(old).toBeDefined();
  let release!: (cookie: string) => void;
  mockGetCookie = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  await act(async () => {
    old!();
  });
  await waitFor(() => expect(release).toBeDefined());
  const before = featureCalls().length;
  await act(async () => {
    publishNetwork({ isConnected: false, isServiceReachable: false });
    release('session=retired');
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(featureCalls()).toHaveLength(before);
  expect(screen.queryByText('TEST-ONLY note')).toBeNull();
  expect(screen.queryByText('TEST-ONLY assigned tag')).toBeNull();
  expect(screen.getByText('TEST-VIP')).toBeOnTheScreen();
  mockGetCookie = async () => 'session=fresh';
  await act(async () => publishNetwork({ isConnected: true, isServiceReachable: true }));
  await screen.findByText('TEST-ONLY note');
  expect(featureCalls()).toHaveLength(before + 3);
  await act(async () => old!());
  expect(featureCalls()).toHaveLength(before + 3);
  expect(featureCalls().every((call) => call.headers.get('Cookie') !== 'session=retired')).toBe(
    true
  );
});

it('rejects a held native callback on background/foreground ABA even before the network monitor observes the event', async () => {
  await native('ios');
  assignedCursor = 'next-page';
  await open();
  await screen.findByText('TEST-ONLY note');
  const old = mockRetainedMore;
  expect(old).toBeDefined();
  let release!: (cookie: string) => void;
  mockGetCookie = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  await act(async () => {
    old!();
  });
  await waitFor(() => expect(release).toBeDefined());
  const before = featureCalls().length;
  await act(async () => {
    appState('background');
    appState('active');
    mockGetCookie = async () => 'session=fresh';
    release('session=retired');
    old!();
    await Promise.resolve();
    await Promise.resolve();
  });
  await screen.findByText('TEST-ONLY note');
  expect(featureCalls()).toHaveLength(before + 3);
  expect(featureCalls().every((call) => call.headers.get('Cookie') !== 'session=retired')).toBe(
    true
  );
  await act(async () => old!());
  expect(featureCalls()).toHaveLength(before + 3);
});

it('refuses feature transport before the selected workspace actor matches the current root', async () => {
  mockSelection.commit(WORKSPACE, [...PERMISSIONS].sort().join(','), {
    client,
    userId: USER,
    sessionId: 'TEST-ONLY retired session',
  });
  await open();
  expect(await screen.findByLabelText('Total orders: 2')).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(0);
  expect(calls.some((call) => call.path.endsWith('/write-capabilities'))).toBe(false);
});

it('does not display a notes page bound to a different customer', async () => {
  noteAnswer = async () => notes(TEST_OTHER_CUSTOMER_ID, 'TEST-ONLY mismatched note');
  await open();
  expect(await screen.findByLabelText('Location: TEST-ONLY Asha location')).toBeOnTheScreen();
  expect(await screen.findByText('Customer notes could not be loaded.')).toBeOnTheScreen();
  expect(screen.queryByText('TEST-ONLY mismatched note')).toBeNull();
});

it('refuses a different member capability on a subsequent opening of the same directory visit', async () => {
  await open(1280);
  await screen.findByText('TEST-ONLY note');
  capabilityMember = '66666666-6666-4666-8666-666666666666';
  await fireEvent.press(screen.getByRole('button', SECOND));
  expect(
    await screen.findByText('You do not have access to customers in this workspace.')
  ).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(3);
});

it('does not start feature transport with a root proof from a different authenticated identity', async () => {
  root = createRootSessionProofFixture(() => ({
    ...mockSession,
    data: {
      user: { id: USER },
      session: { id: 'TEST-ONLY other root session', userId: USER },
    },
  }));
  await open();
  expect(await screen.findByLabelText('Total orders: 2')).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(0);
  expect(calls.some((call) => call.path.endsWith('/write-capabilities'))).toBe(false);
});

it('renders the actual default read-only route through verified StrictMode effect replay', async () => {
  Dimensions.set(buildWindow(390));
  const setup = jest.fn();
  const cleanup = jest.fn();
  function ReplayProbe() {
    useLayoutEffect(() => {
      setup();
      return () => {
        cleanup();
      };
    }, []);
    return null;
  }
  await render(
    <StrictMode>
      <Providers>
        <ReplayProbe />
        <CustomersRoute />
      </Providers>
    </StrictMode>
  );
  expect(setup).toHaveBeenCalledTimes(2);
  expect(cleanup).toHaveBeenCalledTimes(1);
  await fireEvent.press(await screen.findByRole('button', FIRST));
  expect(await screen.findByLabelText('Location: TEST-ONLY Asha location')).toBeOnTheScreen();
  expect(screen.getByText('TEST-ONLY assigned tag')).toBeOnTheScreen();
  expect(await screen.findByText('TEST-ONLY note')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Display name')).toBeNull();
  expect(calls.some((call) => call.path.endsWith('/customer-tags'))).toBe(false);
  for (const call of featureCalls()) {
    expect(call.cache).toBe('no-store');
    expect(call.method === 'GET' || call.path.endsWith('/actor-bound')).toBe(true);
  }
  // The actual default route must not activate any customer write, even through effect replay.
  expect(
    calls.every(
      (call) =>
        call.method === 'GET' ||
        (call.method === 'POST' &&
          (call.path.endsWith('/customers/search') || call.path.endsWith('/actor-bound')))
    )
  ).toBe(true);
});

it('retires held private profile response and a retained assigned-tag callback before a fresh opening', async () => {
  assignedCursor = 'next';
  await open(1280);
  await screen.findByRole('button', { name: 'More assigned tags' });
  const initialCallback = mockRetainedMore;
  expect(initialCallback).toBeDefined();
  const held = deferred();
  let profileReads = 0;
  const snap = (customerId: string, locationLabel: string) =>
    Response.json(
      {
        workspaceId: WORKSPACE,
        memberId: MEMBER,
        userId: USER,
        customerId,
        version: 4,
        displayName: TEST_DETAIL.displayName,
        locationLabel,
      },
      { headers: PRIVATE }
    );
  profileAnswer = async (customerId) =>
    ++profileReads === 1 ? held.promise : snap(customerId, 'TEST-ONLY fresh location');
  await act(async () => {
    blurRoute();
    focusRoute();
  });
  await waitFor(() => expect(profileReads).toBe(1));
  await act(async () => {
    blurRoute();
    focusRoute();
  });
  expect(await screen.findByLabelText('Location: TEST-ONLY fresh location')).toBeOnTheScreen();
  await screen.findByText('TEST-ONLY note');
  const before = featureCalls().length;
  await act(async () => initialCallback?.());
  expect(featureCalls()).toHaveLength(before);
  const retiredResponse = snap(TEST_CUSTOMER_ID, 'TEST-ONLY retired location');
  const decode = jest.spyOn(retiredResponse, 'json');
  await act(async () => held.resolve(retiredResponse));
  expect(decode).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Location: TEST-ONLY retired location')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'More assigned tags' }));
  expect(await screen.findByText('TEST-ONLY next assigned tag')).toBeOnTheScreen();
  expect(featureCalls()).toHaveLength(before + 1);
});

/** Explicit staged generation; never inferred from the role, network, or ordinary route. */
function stagedAdmission() {
  let value: number | null = 1;
  let serial = 1;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(enabled: boolean, notify = true) {
      value = enabled ? ++serial : null;
      if (notify) listeners.forEach((listener) => listener());
    },
  };
}
async function openStaged(
  admission?: ReturnType<typeof stagedAdmission>,
  os: 'ios' | 'android' = 'ios'
) {
  await native(os);
  Dimensions.set(buildWindow(390));
  await render(
    <StrictMode>
      <StagedCustomerDirectoryRoute admission={admission} />
    </StrictMode>,
    { wrapper: Providers }
  );
  await fireEvent.press(await screen.findByRole('button', FIRST));
}
const mutations = () =>
  calls.filter(
    (call) =>
      call.method === 'PATCH' ||
      call.method === 'DELETE' ||
      (call.method === 'POST' && call.path.endsWith('/tags'))
  );

it('staged actual directory absent write admission remains read-only', async () => {
  await openStaged();
  expect(await screen.findByLabelText('Location: TEST-ONLY Asha location')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Display name')).toBeNull();
  expect(calls.some((call) => call.path.endsWith('/customer-tags'))).toBe(false);
  expect(mutations()).toHaveLength(0);
});
it.each(['ios', 'android'] as const)(
  'staged actual directory refreshes profile and tag canonical version after lost write response, with no replay on %s',
  async (os) => {
    await openStaged(stagedAdmission(), os);
    await screen.findByLabelText('Display name');
    writeReplyLost = true;
    await fireEvent.changeText(screen.getByLabelText('Display name'), 'TEST-ONLY edited buyer');
    await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
    const reload = await screen.findByRole('button', { name: 'Reload customer details' });
    expect(mutations()).toHaveLength(1);
    expect(screen.queryByLabelText('Display name')).toBeNull();
    await fireEvent.press(reload);
    expect(await screen.findByDisplayValue('TEST-ONLY edited buyer')).toBeOnTheScreen();
    expect(mutations()).toHaveLength(1);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Add existing tag TEST-ONLY suggested tag' })
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Confirm add tag' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Reload customer details' }));
    expect(await screen.findByText('TEST-ONLY suggested tag')).toBeOnTheScreen();
    expect(mutations()).toHaveLength(2);
    expect(profileVersion).toBe(6);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Remove tag TEST-ONLY suggested tag' })
    );
    expect(
      screen.getByText('Removes it only from this customer, not your workspace.')
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Confirm remove tag' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Reload customer details' }));
    expect(
      await screen.findByRole('button', { name: 'Add existing tag TEST-ONLY suggested tag' })
    ).toBeOnTheScreen();
    expect(mutations()).toHaveLength(3);
    expect(profileVersion).toBe(7);
  }
);
it('retiring staged admission while native credential acquisition is held cannot dispatch through ABA', async () => {
  const admission = stagedAdmission();
  await openStaged(admission);
  await screen.findByLabelText('Display name');
  let release!: (value: string) => void;
  mockGetCookie = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'TEST-ONLY edited buyer');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => {
    admission.set(false);
    admission.set(true);
    mockGetCookie = () => 'session=TEST-ONLY';
    release('session=TEST-ONLY');
  });
  expect(await screen.findByDisplayValue(TEST_DETAIL.displayName)).toBeOnTheScreen();
  expect(mutations()).toHaveLength(0);
});

it('holds the new write opening until both fresh actual list and detail are ready, and permits explicit retry on list failure', async () => {
  await openStaged(stagedAdmission());
  await screen.findByLabelText('Display name');
  writeReplyLost = true;
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'TEST-ONLY edited buyer');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  const reload = await screen.findByRole('button', { name: 'Reload customer details' });
  const heldList = deferred();
  const beforeDetail = calls.filter(
    (call) => call.path === `${BASE}/customers/${TEST_CUSTOMER_ID}`
  ).length;
  listAnswer = () => heldList.promise;
  await fireEvent.press(reload);
  await waitFor(() =>
    expect(
      calls.filter((call) => call.path === `${BASE}/customers/${TEST_CUSTOMER_ID}`)
    ).toHaveLength(beforeDetail + 1)
  );
  expect(screen.getByText('Refreshing customer details…')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Display name')).toBeNull();
  await act(async () => heldList.resolve(Response.json({}, { status: 503 })));
  const retry = await screen.findByRole('button', { name: 'Retry customer details refresh' });
  expect(screen.queryByLabelText('Display name')).toBeNull();
  listAnswer = null;
  await fireEvent.press(retry);
  expect(await screen.findByDisplayValue('TEST-ONLY edited buyer')).toBeOnTheScreen();
  expect(mutations()).toHaveLength(1);
});
it('invalidating the exact selected detail synchronously blocks an in-flight native credential dispatch', async () => {
  await openStaged(stagedAdmission());
  await screen.findByLabelText('Display name');
  let release!: (value: string) => void;
  mockGetCookie = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  await fireEvent.changeText(screen.getByLabelText('Display name'), 'TEST-ONLY edited buyer');
  await fireEvent.press(screen.getByRole('button', { name: 'Save customer profile' }));
  await waitFor(() => expect(release).toBeDefined());
  await act(async () => {
    void queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.includes('detail') && query.queryKey.includes(TEST_CUSTOMER_ID),
      refetchType: 'none',
    });
    mockGetCookie = () => 'session=TEST-ONLY';
    release('session=TEST-ONLY');
  });
  expect(mutations()).toHaveLength(0);
});
it('does not decode held write-only suggestions after staged proof changes before subscribers are notified', async () => {
  const admission = stagedAdmission();
  const held = deferred();
  suggestionsAnswer = () => held.promise;
  await openStaged(admission);
  await waitFor(() =>
    expect(calls.some((call) => call.path.endsWith('/customer-tags'))).toBe(true)
  );
  const response = Response.json({
    actor: { workspaceId: WORKSPACE, memberId: MEMBER, userId: USER },
    items: [{ id: NOTE, name: 'TEST-ONLY retired private suggestion' }],
    nextCursor: null,
  });
  const decode = jest.spyOn(response, 'json');
  await act(async () => {
    admission.set(false, false);
    held.resolve(response);
  });
  expect(decode).not.toHaveBeenCalled();
  expect(screen.queryByText('TEST-ONLY retired private suggestion')).toBeNull();
  expect(mutations()).toHaveLength(0);
});
