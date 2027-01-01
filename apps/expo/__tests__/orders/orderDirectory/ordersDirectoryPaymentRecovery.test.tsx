import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IDEMPOTENCY_KEY_HEADER, type Permission } from '@repo/contracts';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react-native';
import type { ComponentProps, PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';

import { routeConnection } from '../../utils/connectionFixture';
import { blurRoute, focusRoute, resetRouterMock } from '../../utils/customerRouterMock';
import {
  capabilityFor,
  createdOrderBody,
  listedOrder,
  LISTED_ORDER_ID,
  MEMBER_ID,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
} from '../../utils/ordersRouteHarness';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';

const PERMISSIONS: Permission[] = [
  'orders.read',
  'orders.create',
  'orders.recordPayment',
  'orders.recordRefund',
];
const originalPlatform = Platform.OS;
const originalDimensions = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
const readySession = () => ({
  data: {
    user: { id: 'TEST-ONLY user' },
    session: { id: 'TEST-ONLY session', userId: 'TEST-ONLY user' },
  },
  isPending: false,
  isRefetching: false,
  error: null,
});
let mockSession = readySession();
let mockWorkspaceId = WORKSPACE_ID;
const mockRoot = createRootSessionProofFixture(() => mockSession);
const mockAtom = createMirroredSessionAtom(() => mockSession);
const mockSelection = createWorkspaceSelectionProof();
let mockRetainedSubmit: (() => void) | undefined;
let mockRetainedConfirm: (() => void) | undefined;
let mockClient: ApiClient;
let cache: QueryClient;

jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));
jest.mock('@/orders/createOrderEntry/connection', () => ({
  ...jest.requireActual('@/orders/createOrderEntry/connection'),
  createOrderConnectionProof: jest.requireActual('../../utils/connectionFixture').routeConnection
    .proof,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: mockWorkspaceId, permissions: PERMISSIONS },
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockAtom.atom;
        },
      },
    },
  },
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (props.testID === 'ledger-payment-submit' && props.onPress)
        mockRetainedSubmit = () => props.onPress?.({} as never);
      if (props.testID === 'order-action-confirm' && props.onPress)
        mockRetainedConfirm = () => props.onPress?.({} as never);
      return <actual.Button {...props} />;
    },
  };
});

function commitSelection(workspaceId: string) {
  mockWorkspaceId = workspaceId;
  mockSelection.commit(workspaceId, [...PERMISSIONS].sort().join(','), {
    userId: mockSession.data.user.id,
    sessionId: mockSession.data.session.id,
    client: mockClient,
  });
}

beforeEach(() => {
  Platform.OS = 'ios';
  Dimensions.set(buildWindow(393));
  mockSession = readySession();
  mockRoot.notify();
  mockAtom.notify();
  mockWorkspaceId = WORKSPACE_ID;
  mockRetainedSubmit = undefined;
  mockRetainedConfirm = undefined;
  routeConnection.setLive(true);
  resetRouterMock();
});
afterEach(async () => {
  await act(async () => cleanup());
  cache?.clear();
  Dimensions.set(originalDimensions);
  Platform.OS = originalPlatform;
  mockSelection.retire();
  mockRetainedSubmit = undefined;
});

/** Synthetic local transport: the first payment is committed but its response may be lost.
 * Its delayed ledger visibility models the indistinguishable client-side ambiguous outcome. */
function createSyntheticServer() {
  const calls: { path: string; method: string; key: string | null; body?: unknown }[] = [];
  const recorded = new Map<string, unknown>();
  let rejectFirst!: (error: unknown) => void;
  let resolveFirst!: (response: Response) => void;
  let resolveConfirm!: (response: Response) => void;
  const confirmResponse = new Promise<Response>((resolve) => {
    resolveConfirm = resolve;
  });
  const firstResponse = new Promise<Response>((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  // Every unexpected request fails immediately rather than falling through to any network.
  let refusedOriginalWorkspace = false;
  const order = listedOrder();
  let nextDetail: Promise<Response> | undefined;
  let detailRemaining = order.payment.remainingMinor;
  const paymentResponse = (memberId: string, status: number) =>
    Response.json(
      {
        entry: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          orderId: LISTED_ORDER_ID,
          kind: 'payment',
          amountMinor: 100,
          method: 'upi',
          reference: 'TEST-ONLY reference',
          recordedByMemberId: memberId,
          recordedAt: '2026-12-30T10:00:00.000Z',
        },
        ledger: {
          paymentStatus: 'partially_paid',
          totalMinor: 900,
          paidMinor: 100,
          refundedMinor: 0,
          netMinor: 100,
          remainingMinor: 800,
        },
      },
      { status }
    );
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path } = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    );
    const method = init?.method ?? 'GET';
    const key = new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, key, body });
    const scope = /^\/api\/workspaces\/([^/]+)(\/.*)$/.exec(path);
    if (!scope) throw new Error('Unexpected synthetic route');
    const [, workspaceId, suffix] = scope;
    if (suffix === '/write-capabilities' && method === 'GET') {
      if (workspaceId === WORKSPACE_ID && refusedOriginalWorkspace)
        return Response.json({}, { status: 403 });
      return Response.json(capabilityFor({ workspaceId, permissions: PERMISSIONS }));
    }
    if (suffix === '/orders' && method === 'GET')
      return Response.json({ items: [order], nextCursor: null });
    if (suffix === '/orders/search' && method === 'POST')
      return Response.json({ items: [order], nextCursor: null });
    if (suffix === '/orders/' + LISTED_ORDER_ID && method === 'GET') {
      if (nextDetail) {
        const response = nextDetail;
        nextDetail = undefined;
        return response;
      }
      return Response.json({
        order: {
          ...createdOrderBody(order.customerId, order.orderNumber).order,
          id: order.id,
          paymentStatus:
            detailRemaining === 900 ? 'unpaid' : detailRemaining === 0 ? 'paid' : 'partially_paid',
          payment: {
            paidMinor: 900 - detailRemaining,
            refundedMinor: 0,
            netPaidMinor: 900 - detailRemaining,
            remainingMinor: detailRemaining,
          },
        },
      });
    }
    if (suffix === '/orders/' + LISTED_ORDER_ID + '/confirm' && method === 'POST')
      return confirmResponse;
    if (suffix === '/orders/' + LISTED_ORDER_ID + '/payments' && method === 'POST') {
      if (!key) throw new Error('Synthetic payment has no idempotency key');
      const prior = recorded.get(key);
      if (prior && JSON.stringify(prior) !== JSON.stringify(body))
        throw new Error('Synthetic key used with different payment');
      recorded.set(key, body);
      if (
        calls.filter((call) => call.method === 'POST' && call.path.endsWith('/payments')).length ===
        1
      )
        return firstResponse;
      return paymentResponse(MEMBER_ID, prior ? 200 : 201);
    }
    throw new Error('Unexpected synthetic request: ' + method + ' ' + path);
  });
  return {
    calls,
    recorded,
    refuseConfirm: () => resolveConfirm(Response.json({}, { status: 403 })),
    fetchMock,
    loseResponse: () => rejectFirst(new TypeError('TEST-ONLY lost payment response')),
    mismatchedSuccess: () =>
      resolveFirst(paymentResponse('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 201)),
    payments: () =>
      calls.filter((call) => call.method === 'POST' && call.path.endsWith('/payments')),
    holdNextDetail(response: Promise<Response>) {
      nextDetail = response;
    },
    setDetailRemaining(value: number) {
      detailRemaining = value;
    },
    refuseOriginalWorkspace(value: boolean) {
      refusedOriginalWorkspace = value;
    },
  };
}

async function mount(
  server: ReturnType<typeof createSyntheticServer>,
  getCookie: () => string | Promise<string> = () => 'session=TEST-ONLY'
) {
  mockClient = createApiClient('http://api.test', {
    fetch: server.fetchMock,
    auth: { usesBrowserCookies: false, getCookie },
  });
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
  });
  commitSelection(WORKSPACE_ID);
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={cache}>
        <ApiClientProvider client={mockClient}>
          <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
            <mockRoot.Wrapper>{children}</mockRoot.Wrapper>
          </ThemeModeProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    );
  }
  const view = await render(<OrdersRoute />, { wrapper: Wrapper });
  return {
    switchWorkspace: async (id: string) => {
      await act(async () => commitSelection(id));
      await view.rerender(<OrdersRoute />);
    },
    batchedWorkspaceRoundTrip: async () => {
      await act(async () => {
        commitSelection(OTHER_WORKSPACE_ID);
        commitSelection(WORKSPACE_ID);
      });
      await view.rerender(<OrdersRoute />);
    },
  };
}

/** Re-enter exactly the same amount and reference; even a retired form's local state must
 * not be required to preserve the original pending operation's idempotency key. */
async function enterPayment() {
  await fireEvent.changeText(await screen.findByTestId('ledger-payment-amount'), '1.00');
  await fireEvent.changeText(screen.getByTestId('ledger-payment-reference'), 'TEST-ONLY reference');
}

it.each(['focus', 'connection'] as const)(
  'retains one pending payment across %s retirement without stale callbacks or duplicate keys',
  async (outage) => {
    const server = createSyntheticServer();
    await mount(server);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
    expect(await screen.findByText('TEST-ONLY item')).toBeOnTheScreen();
    await enterPayment();
    const staleSubmit = mockRetainedSubmit!;
    await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
    await waitFor(() => expect(server.payments()).toHaveLength(1));
    expect(server.payments()[0]).toMatchObject({
      key: expect.any(String),
      body: { amountMinor: 100, method: 'upi', reference: 'TEST-ONLY reference' },
    });
    try {
      await act(async () => {
        if (outage === 'focus') blurRoute();
        else routeConnection.setLive(false);
        staleSubmit();
      });
      expect(screen.queryByText('TEST-ONLY item')).toBeNull();
      expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open order ORD-000001' })).toBeNull();
      expect(server.payments()).toHaveLength(1);
      // The seller cannot know the first payment committed, and retries after reconnect.
      await act(async () => server.loseResponse());
      await act(async () => {
        if (outage === 'focus') focusRoute();
        else routeConnection.setLive(true);
      });
      expect(await screen.findByText('TEST-ONLY item')).toBeOnTheScreen();
      await act(async () => staleSubmit());
      expect(server.payments()).toHaveLength(1);
      await enterPayment();
      await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
      await waitFor(() => expect(server.payments()).toHaveLength(2));
      expect(server.payments()[1]?.key).toBe(server.payments()[0]?.key);
      expect(server.payments()[1]?.body).toEqual(server.payments()[0]?.body);
      expect(server.recorded.size).toBe(1);
    } finally {
      // Ensure a failing regression test never leaves an unresolved request.
      server.loseResponse();
    }
  }
);

it('reopens workspace A with a fresh capability visit after A is refused and B is selected', async () => {
  const server = createSyntheticServer();
  server.refuseOriginalWorkspace(true);
  const view = await mount(server);
  expect(
    await screen.findByText('Order access changed. Reopen the workspace and try again.')
  ).toBeOnTheScreen();
  expect(
    server.calls.filter(
      (call) => call.path.endsWith('/write-capabilities') && call.path.includes(WORKSPACE_ID)
    )
  ).toHaveLength(1);
  server.refuseOriginalWorkspace(false);
  await view.switchWorkspace(OTHER_WORKSPACE_ID);
  expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
  await view.switchWorkspace(WORKSPACE_ID);
  expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
  expect(
    server.calls.filter(
      (call) => call.path.endsWith('/write-capabilities') && call.path.includes(WORKSPACE_ID)
    )
  ).toHaveLength(2);
  expect(server.payments()).toHaveLength(0);
});

it('retires a payment held in native cookie lookup when the selected detail closes with Back', async () => {
  const server = createSyntheticServer();
  let hold = false;
  let held = false;
  let release!: (cookie: string) => void;
  const delayedCookie = new Promise<string>((resolve) => {
    release = resolve;
  });
  const getCookie = () => {
    if (!hold) return 'session=TEST-ONLY';
    hold = false;
    held = true;
    return delayedCookie;
  };
  await mount(server, getCookie);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await enterPayment();
  hold = true;
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(held).toBe(true));
  expect(server.payments()).toHaveLength(0);
  try {
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
    await act(async () => release('session=TEST-ONLY'));
    expect(server.payments()).toHaveLength(0);
  } finally {
    release('session=TEST-ONLY');
    if (server.payments().length) server.loseResponse();
  }
});

it('preserves the exact ambiguous payment body and key instead of accepting a different amount or reference', async () => {
  const server = createSyntheticServer();
  await mount(server);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await enterPayment();
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(1));
  await act(async () => server.loseResponse());
  await screen.findByTestId('ledger-payment-unresolved');
  const amount = screen.queryByTestId('ledger-payment-amount');
  if (amount) await fireEvent.changeText(amount, '2.00');
  const reference = screen.queryByTestId('ledger-payment-reference');
  if (reference) await fireEvent.changeText(reference, 'TEST-ONLY different reference');
  const paymentForm = screen.queryByTestId('ledger-payment-form');
  const cash = paymentForm && within(paymentForm).queryByTestId('payment-method-cash');
  if (cash) await fireEvent.press(cash);
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(2));
  expect(server.payments()[1]?.key).toBe(server.payments()[0]?.key);
  expect(server.payments()[1]?.body).toEqual(server.payments()[0]?.body);
  expect(server.recorded.size).toBe(1);
});

it('does not dispatch a retired search held in the native credentials lookup after a newer filter commits', async () => {
  const server = createSyntheticServer();
  let hold = false;
  let held = false;
  let release!: (cookie: string) => void;
  const delayedCookie = new Promise<string>((resolve) => {
    release = resolve;
  });
  await mount(server, () => {
    if (!hold) return 'session=TEST-ONLY';
    hold = false;
    held = true;
    return delayedCookie;
  });
  await screen.findByRole('button', { name: 'Open order ORD-000001' });
  const searches = () =>
    server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/orders/search'));
  try {
    hold = true;
    await fireEvent.changeText(screen.getByLabelText('Search orders'), 'TEST-ONLY old filter');
    await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
    await waitFor(() => expect(held).toBe(true));
    expect(searches()).toHaveLength(0);
    await fireEvent.changeText(screen.getByLabelText('Search orders'), 'TEST-ONLY new filter');
    await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
    await waitFor(() => expect(searches()).toHaveLength(1));
    expect(searches()[0]?.body).toMatchObject({ search: 'TEST-ONLY new filter' });
    await act(async () => release('session=TEST-ONLY'));
    expect(searches()).toHaveLength(1);
  } finally {
    release('session=TEST-ONLY');
  }
});

it('an actual late detail refusal from an earlier opening still hides the reopened order in the same visit', async () => {
  const server = createSyntheticServer();
  let resolve!: (response: Response) => void;
  const delayed = new Promise<Response>((done) => {
    resolve = done;
  });
  await mount(server);
  server.holdNextDetail(delayed);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  const detailReads = () =>
    server.calls.filter(
      (call) => call.method === 'GET' && call.path.endsWith('/orders/' + LISTED_ORDER_ID)
    );
  await waitFor(() => expect(detailReads()).toHaveLength(1));
  try {
    await fireEvent.press(await screen.findByRole('button', { name: 'Back to orders' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
    expect(await screen.findByText('TEST-ONLY item')).toBeOnTheScreen();
    expect(detailReads()).toHaveLength(2);
    await act(async () => resolve(Response.json({}, { status: 403 })));
    await waitFor(() => expect(screen.queryByText('TEST-ONLY item')).toBeNull());
    expect(screen.queryByTestId('ledger-payment-submit')).toBeNull();
  } finally {
    resolve(Response.json({}, { status: 403 }));
  }
});

it('a batched committed workspace B to A transition rotates the refused A capability visit before render', async () => {
  const server = createSyntheticServer();
  server.refuseOriginalWorkspace(true);
  const view = await mount(server);
  expect(
    await screen.findByText('Order access changed. Reopen the workspace and try again.')
  ).toBeOnTheScreen();
  server.refuseOriginalWorkspace(false);
  await view.batchedWorkspaceRoundTrip();
  expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
  expect(
    server.calls.filter(
      (call) => call.path.endsWith('/write-capabilities') && call.path.includes(WORKSPACE_ID)
    )
  ).toHaveLength(2);
});

it('keeps an unresolved payment visible but never sends it when a fresh balance is smaller than the original amount', async () => {
  const server = createSyntheticServer();
  await mount(server);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await enterPayment();
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(1));
  await act(async () => blurRoute());
  await act(async () => server.loseResponse());
  server.setDetailRemaining(50);
  await act(async () => focusRoute());
  await screen.findByText('TEST-ONLY item');
  expect(await screen.findByTestId('payment-remaining')).toHaveTextContent(/₹0\.50$/);
  expect(await screen.findByTestId('ledger-payment-unresolved')).toBeOnTheScreen();
  const retry = screen.queryByTestId('ledger-payment-submit');
  if (retry) await fireEvent.press(retry);
  await act(async () => undefined);
  expect(server.payments()).toHaveLength(1);
  expect(server.recorded.size).toBe(1);
});

it('blocks an opposite-kind refund while the prior payment is unresolved even with fresh refundable balance', async () => {
  const server = createSyntheticServer();
  await mount(server);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await enterPayment();
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(1));
  await act(async () => blurRoute());
  await act(async () => server.loseResponse());
  server.setDetailRemaining(800);
  await act(async () => focusRoute());
  await screen.findByText('TEST-ONLY item');
  expect(await screen.findByTestId('ledger-payment-unresolved')).toBeOnTheScreen();
  expect(await screen.findByTestId('ledger-refund-unresolved')).toBeOnTheScreen();
  const refundAmount = screen.queryByTestId('ledger-refund-amount');
  if (refundAmount) await fireEvent.changeText(refundAmount, '0.50');
  const refundSubmit = screen.queryByTestId('ledger-refund-submit');
  if (refundSubmit) await fireEvent.press(refundSubmit);
  await act(async () => undefined);
  expect(
    server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/refunds'))
  ).toHaveLength(0);
  expect(server.payments()).toHaveLength(1);
  expect(server.recorded.size).toBe(1);
});

it('never confirms a structurally valid payment receipt from a different recording member', async () => {
  const server = createSyntheticServer();
  await mount(server);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
  await enterPayment();
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(1));
  await act(async () => server.mismatchedSuccess());
  expect(await screen.findByTestId('ledger-payment-unresolved')).toBeOnTheScreen();
  expect(screen.queryByTestId('ledger-payment-recorded')).toBeNull();
  await fireEvent.press(screen.getByTestId('ledger-payment-submit'));
  await waitFor(() => expect(server.payments()).toHaveLength(2));
  expect(server.payments()[1]?.key).toBe(server.payments()[0]?.key);
  expect(server.payments()[1]?.body).toEqual(server.payments()[0]?.body);
  expect(server.recorded.size).toBe(1);
});

it.each(['current detail', 'reopened detail'] as const)(
  'retires the order visit before any cache refetch or repeated confirm after a 403 from %s',
  async (kind) => {
    const server = createSyntheticServer();
    await mount(server);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
    const confirm = await screen.findByTestId('order-action-confirm');
    const stale = mockRetainedConfirm!;
    const confirmCalls = () =>
      server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/confirm'));
    const detailReads = () =>
      server.calls.filter(
        (call) => call.method === 'GET' && call.path.endsWith('/orders/' + LISTED_ORDER_ID)
      );
    await fireEvent.press(confirm);
    await waitFor(() => expect(confirmCalls()).toHaveLength(1));
    try {
      if (kind === 'reopened detail') {
        await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
        await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000001' }));
        await screen.findByText('TEST-ONLY item');
      }
      const readsBeforeRefusal = detailReads().length;
      await act(async () => server.refuseConfirm());
      await waitFor(() => expect(screen.queryByText('TEST-ONLY item')).toBeNull());
      expect(screen.queryByTestId('order-action-confirm')).toBeNull();
      await act(async () => stale());
      expect(confirmCalls()).toHaveLength(1);
      expect(detailReads()).toHaveLength(readsBeforeRefusal);
    } finally {
      server.refuseConfirm();
    }
  }
);
