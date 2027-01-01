import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import type { Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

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
    getCookie: async () => 'session=TEST-ONLY',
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
let connection: ReturnType<typeof createConnection>;

/** A synthetic connection proof with a retired generation for each offline/online event. */
function createConnection() {
  let epoch = 1;
  let current: number | null = 1;
  const listeners = new Set<() => void>();
  const proof: CapabilityConnectionProof = {
    getSnapshot: () => current,
    subscribe(notify) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  return {
    proof,
    set(online: boolean) {
      current = online ? ++epoch : null;
      listeners.forEach((notify) => notify());
    },
  };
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
  if (url.pathname === `${BASE}/write-capabilities`)
    return Response.json(
      {
        workspaceId: WORKSPACE,
        memberId: MEMBER,
        currency: 'INR',
        permissions: PERMISSIONS,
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
        items: [{ id: TAG, name: 'TEST-ONLY assigned tag' }],
        nextCursor: null,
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

const oldWindow = Dimensions.get('window');
const oldScreen = Dimensions.get('screen');
beforeEach(() => {
  resetRouterMock();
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
  connection = createConnection();
  noteAnswer = async (customerId) => notes(customerId, 'TEST-ONLY note');
  jest.spyOn(globalThis, 'fetch').mockImplementation(serve);
});
afterEach(() => {
  jest.restoreAllMocks();
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: oldWindow, screen: oldScreen }));

/** Opens the current customer from the actual mounted route, not an isolated feature panel. */
async function open(width = 390) {
  Dimensions.set(buildWindow(width));
  const view = await render(
    <CustomersRoute featuresEnabled featureConnection={connection.proof} />,
    { wrapper: Providers }
  );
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
  connection.set(false);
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
    connection.set(false);
    connection.set(true);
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
