// P0-26 mounted acceptance for the guarded order step journey on /orders/:orderId. It mounts the real route, host, detail
// screen, step mutation and typed client over a stateful synthetic server double. Only the Better Auth session, the
// workspace selection and the Expo Router navigator are stood in for. It proves: one guarded POST per press, a server
// refetch after each answer, no payment, restock or stock write anywhere on the path, and that an in-flight step is
// retired (no replay, no refetch, no cache entry) when the session, client, workspace, role or read access changes.
// Limits: session, workspace selection and router are synthetic stubs in a Jest render, so this is route-level evidence
// only, not real Better Auth, native or device proof.
import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import {
  compatibleOrderDetailResponseSchema,
  compatibleOrderStepResponseSchema,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Dimensions } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';
import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';

import { createOrderDirectoryAuthorityFixture } from '../../utils/orderDirectoryAuthorityFixture';
import { buildWindow } from '../../utils/quickEditFixtures';

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
type MockSelection = {
  selectedWorkspace: { id: string; name: string; permissions: string[] };
  isSelectionReady: boolean;
};
let mockSession: MockSession;
let mockSelection: MockSelection;
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => (mockSelection.isSelectionReady ? mockSelection.selectedWorkspace : null),
  () => apiClient
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));
// The one canonical detail host is mounted by the deep link route and by the Orders landing embed.
let surface: 'deepLink' | 'landing' = 'deepLink';

jest.mock('expo-router', () => ({
  ...jest.requireActual('../../utils/customerRouterMock').expoRouterModule,
  router: { back: jest.fn(), canGoBack: jest.fn(() => true), replace: jest.fn() },
  useLocalSearchParams: () => ({ orderId: '00000000-0000-4000-8000-000000000011' }),
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    ...mockSelection,
    workspaces: [],
    selectWorkspace: jest.fn(),
    selectionProof: mockAuthority.selection,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockAuthority.atom;
        },
      },
    },
  },
}));

/** Builds a contract-valid v4 UUID from a small number so fixtures stay readable. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WORKSPACE_A = uuid(1);
const WORKSPACE_B = uuid(2);
const ORDER_ID = uuid(11);
const USER_ID = uuid(91);
const SESSION_ID = 'TEST-ONLY session';
const WRITE_PERMISSIONS = ['orders.read', 'orders.create'];
const READ_ONLY_PERMISSIONS = ['orders.read'];
const STAMP = '2026-12-30T10:00:00.000Z';

type WorldOrder = {
  version: number;
  status: string;
  fulfilmentStatus: string;
  returnStatus: string;
};
type StepOutcome = Response | Promise<Response | undefined> | undefined;

// The one order the synthetic server holds, visible only in workspace A; the server double changes it per step.
let order: WorldOrder;
// What the server answers a step with; undefined applies the transition and answers the real order.
let stepOutcome: (suffix: string) => StepOutcome;
let heldSearch: Promise<Response> | undefined;
let calls: { method: string; path: string; body: string | undefined }[];
let queryClient: QueryClient;
let apiClient: ApiClient;

/** The transitions each step applies, mirroring the server state machine the contract guards describe. */
const TRANSITIONS: Record<string, (state: WorldOrder) => WorldOrder> = {
  pack: (state) => ({ ...state, fulfilmentStatus: 'packed' }),
  ship: (state) => ({ ...state, status: 'shipped', fulfilmentStatus: 'shipped' }),
  deliver: (state) => ({ ...state, status: 'delivered', fulfilmentStatus: 'delivered' }),
  'return/request': (state) => ({ ...state, returnStatus: 'requested' }),
  'return/approve': (state) => ({ ...state, returnStatus: 'approved' }),
  'return/receive': (state) => ({ ...state, returnStatus: 'received' }),
};

/** Builds the full order body the contract accepts from the server double's current state. */
function orderBody() {
  return {
    id: ORDER_ID,
    version: order.version,
    orderNumber: 'ORD-000301',
    customerId: uuid(71),
    conversationId: null,
    currency: 'INR',
    status: order.status,
    paymentStatus: 'unpaid',
    fulfilmentStatus: order.fulfilmentStatus,
    returnStatus: order.returnStatus,
    fulfilmentMethod: 'courier',
    items: [
      {
        lineId: uuid(81),
        variantId: uuid(31),
        productName: 'TEST-ONLY Linen shirt',
        variantLabel: null,
        sku: null,
        quantity: 2,
        unitPriceMinor: 12000,
        taxBasisPoints: 0,
        discountMinor: 0,
        grossMinor: 24000,
        netMinor: 24000,
        taxMinor: 0,
        totalMinor: 24000,
      },
    ],
    totals: {
      subtotalMinor: 24000,
      discountMinor: 0,
      taxMinor: 0,
      shippingMinor: 0,
      totalMinor: 24000,
    },
    shippingAddress: null,
    notes: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 24000 },
  };
}

/** A refusal in the shape the typed client turns into an API error. */
function refusal(status: number, code: string) {
  return Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });
}

/** Answers one synthetic request; only workspace A owns the order, so any other workspace sees a 404. */
async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  );
  const method = init?.method ?? 'GET';
  calls.push({
    method,
    path: url.pathname,
    body: typeof init?.body === 'string' ? init.body : undefined,
  });
  if (method === 'GET' && url.pathname.endsWith('/write-capabilities')) {
    const workspaceId = url.pathname.split('/')[3];
    return Response.json({
      workspaceId,
      memberId: uuid(41),
      currency: 'INR',
      permissions: mockSelection.selectedWorkspace.permissions,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  }
  if (
    method === 'POST' &&
    url.pathname === `/api/workspaces/${WORKSPACE_A}/orders/search` &&
    heldSearch
  ) {
    return heldSearch;
  }
  if (method === 'GET' && url.pathname === `/api/workspaces/${WORKSPACE_A}/orders`) {
    const { payment, ...rest } = orderBody();
    const listRow = {
      id: rest.id,
      orderNumber: rest.orderNumber,
      customerId: rest.customerId,
      conversationId: null,
      currency: rest.currency,
      status: rest.status,
      paymentStatus: rest.paymentStatus,
      fulfilmentStatus: rest.fulfilmentStatus,
      returnStatus: rest.returnStatus,
      lineCount: 1,
      unitCount: 2,
      totalMinor: rest.totals.totalMinor,
      payment,
      createdAt: STAMP,
      updatedAt: STAMP,
    };
    return Response.json({ items: [listRow], nextCursor: null });
  }
  const match = /^\/api\/workspaces\/([^/]+)\/orders\/([^/]+)(?:\/(.+))?$/.exec(url.pathname);
  if (!match) return refusal(404, 'not_found');
  const [, workspaceId, orderId, suffix] = match;
  if (workspaceId !== WORKSPACE_A || orderId !== ORDER_ID) return refusal(404, 'not_found');
  if (method === 'GET' && !suffix) {
    compatibleOrderDetailResponseSchema.parse({ order: orderBody() });
    return Response.json({ order: orderBody() });
  }
  if (method === 'POST' && suffix === 'return-position/actor-bound') {
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedMemberId: uuid(41),
      expectedUserId: USER_ID,
    });
    const current = orderBody();
    return Response.json(
      {
        workspaceId: WORKSPACE_A,
        memberId: uuid(41),
        userId: USER_ID,
        position: {
          orderId: ORDER_ID,
          orderVersion: current.version,
          status: current.status,
          fulfilmentStatus: current.fulfilmentStatus,
          returnStatus: current.returnStatus,
          ledger: 'deducted',
          restockOpen: current.returnStatus === 'received',
          lines: current.items.map((item) => ({
            orderItemId: item.lineId,
            orderedQuantity: item.quantity,
            deductedQuantity: item.quantity,
            restockedQuantity: null,
          })),
        },
      },
      { headers: { 'cache-control': 'private, no-store' } }
    );
  }
  if (method === 'GET' && suffix === 'payment-history') {
    return Response.json({ items: [], nextCursor: null });
  }
  const transition = suffix ? TRANSITIONS[suffix] : undefined;
  if (method === 'POST' && suffix && transition) {
    const override = await stepOutcome(suffix);
    if (override) return override;
    order = { ...transition(order), version: order.version + 1 };
    // A step answers the public order, which carries no payment summary; only the detail read adds it.
    const { payment: _payment, ...stepOrder } = orderBody();
    compatibleOrderStepResponseSchema.parse({ order: stepOrder });
    return Response.json({ order: stepOrder });
  }
  return refusal(404, 'not_found');
}

/** One manually settled server answer, so a test can change the scope while a step is in flight. */
function holdSteps() {
  let release: (value?: Response) => void = () => undefined;
  const held = new Promise<Response | undefined>((resolve) => {
    release = (value) => resolve(value);
  });
  stepOutcome = () => held;
  return { release };
}

/** The detail reads the server received for the synthetic order. */
const orderReads = () =>
  calls.filter((call) => call.method === 'GET' && call.path.endsWith(`/orders/${ORDER_ID}`));
/** Every request the server received that is not a read. */
const writes = () =>
  calls.filter(
    (call) => call.method !== 'GET' && !call.path.endsWith('/return-position/actor-bound')
  );
/** The step suffix of each write, such as `pack` or `return/approve`. */
const writePaths = () => writes().map((call) => call.path.split(`/orders/${ORDER_ID}/`)[1]);

/** The tree the route sits in; it reads the client through a holder so a test can replace the transport. */
function TransportTree({ children }: React.PropsWithChildren) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={apiClient}>
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          {children}
        </ThemeModeProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

const AuthorizedTree = mockAuthority.wrap(TransportTree);
function Tree() {
  return (
    <AuthorizedTree>
      {surface === 'landing' ? <OrdersRoute /> : <OrderDetailRoute />}
    </AuthorizedTree>
  );
}

/** Lets pending promises, effects and any refetch the screen would start run to completion. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
}

/** Renders the mounted route and waits for the order to be read and shown. */
async function openOrder() {
  const view = await render(<Tree />);
  if (surface === 'landing') {
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000301' }));
  }
  await screen.findByTestId('order-actions');
  return view;
}

/** Every step button the detail shows, without the success and error notices that share the prefix. */
function stepButtons() {
  return screen
    .queryAllByTestId(/^order-action-[a-z]/)
    .filter((node) => !/success|error/.test(String(node.props.testID)));
}

/** Everything cached that still mentions the packed version or the given workspace, as serialized text. */
function cachedTextMatching(pattern: RegExp) {
  return queryClient
    .getQueryCache()
    .findAll()
    .map((query) => JSON.stringify([query.queryKey, query.state.data]))
    .filter((text) => pattern.test(text));
}

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
beforeEach(() => {
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  mockSession = {
    data: { user: { id: USER_ID }, session: { id: SESSION_ID, userId: USER_ID } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  mockSelection = {
    selectedWorkspace: { id: WORKSPACE_A, name: 'TEST-ONLY A', permissions: WRITE_PERMISSIONS },
    isSelectionReady: true,
  };
  order = {
    version: 4,
    status: 'processing',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
  };
  surface = 'deepLink';
  stepOutcome = () => undefined;
  heldSearch = undefined;
  calls = [];
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const fetchDouble = jest.fn(serve);
  apiClient = createApiClient('http://api.test', { fetch: fetchDouble });
});

afterEach(() => {
  queryClient.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
});

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('guarded step journey, %s layout', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('walks pack → ship → deliver → return request → approve → receive with one POST per press, a refetch after each and no payment, restock or stock write', async () => {
    await openOrder();
    expect(orderReads()).toHaveLength(1);

    const journey = [
      ['pack', 'order-action-pack', 'Order marked packed.'],
      ['ship', 'order-action-ship', null],
      ['deliver', 'order-action-deliver', null],
      ['return/request', 'order-action-requestReturn', null],
      ['return/approve', 'order-action-approveReturn', null],
      ['return/receive', 'order-action-receiveReturn', null],
    ] as const;
    for (const [index, [suffix, testID, message]] of journey.entries()) {
      await fireEvent.press(await screen.findByTestId(testID));
      await waitFor(() => expect(screen.getByTestId('order-action-success')).toBeOnTheScreen());
      // The screen re-reads the order after the answer, so each button is the server's next step, never a guess.
      await waitFor(() => expect(orderReads()).toHaveLength(index + 2));
      expect(writePaths()).toEqual(journey.slice(0, index + 1).map(([path]) => path));
      if (message) expect(screen.getByText(message)).toBeOnTheScreen();
      expect(suffix).toBe(writePaths()[index]);
    }

    expect(writes()[0]?.body).toBe(JSON.stringify({ expectedVersion: 4 }));
    expect(screen.getByTestId('return-status')).toHaveTextContent(/received/i);
    // Canonical actor-bound read is independent of the hard-false restock writer.
    await screen.findByTestId('return-stock-read-only');
    expect(
      calls.filter((call) => call.path.endsWith('/return-position/actor-bound')).length
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId('restock-form')).toBeNull();
    const forbiddenPath =
      /return\/restock|return-position$|payments|refunds|stock|inventory|products|invoice/;
    expect(calls.filter((call) => forbiddenPath.test(call.path))).toEqual([]);
    expect(writes().every((call) => call.method === 'POST')).toBe(true);
  });
});

describe('guarded step refusals', () => {
  beforeEach(() => Dimensions.set(buildWindow(1280)));

  it.each([
    ['a version conflict', 409, 'version_conflict'],
    ['a forbidden member', 403, 'forbidden'],
    ['a signed-out session', 401, 'unauthorized'],
    ['a write gate that is off', 503, 'write_unavailable'],
  ])('sends the step once and shows no success for %s', async (_label, status, code) => {
    stepOutcome = () => refusal(status, code);
    await openOrder();

    await fireEvent.press(await screen.findByTestId('order-action-pack'));

    if (status === 401 || status === 403) {
      // The canonical direct opening treats actual actor refusals as access loss, not a retryable inline write error.
      expect(await screen.findByTestId('order-detail-read-error')).toBeOnTheScreen();
      expect(screen.queryByTestId('order-actions')).toBeNull();
    } else {
      await waitFor(() => expect(screen.getByTestId('order-action-error')).toBeOnTheScreen());
    }
    await settle();
    if (status === 401 || status === 403) {
      expect(queryClient.getQueriesData({ queryKey: ['orders'] })).toEqual([]);
      expect(cachedTextMatching(new RegExp(ORDER_ID + '|ORD-000301'))).toEqual([]);
      expect(orderReads()).toHaveLength(1);
    }
    expect(screen.queryByTestId('order-action-success')).toBeNull();
    expect(writePaths()).toEqual(['pack']);
    expect(order).toMatchObject({ version: 4, fulfilmentStatus: 'unfulfilled' });
  });

  it('disables every step while one is in flight, so a second press cannot send a second write', async () => {
    const gate = holdSteps();
    await openOrder();

    await fireEvent.press(await screen.findByTestId('order-action-pack'));
    await waitFor(() => expect(writes()).toHaveLength(1));
    for (const button of stepButtons()) expect(button).toBeDisabled();
    await fireEvent.press(screen.getByTestId('order-action-pack'));
    await fireEvent.press(screen.getByTestId('order-action-cancel'));
    gate.release();
    await waitFor(() => expect(screen.getByTestId('order-action-success')).toBeOnTheScreen());

    expect(writePaths()).toEqual(['pack']);
  });

  it('shows steps disabled and sends no write for a member who may only read orders', async () => {
    mockSelection.selectedWorkspace.permissions = READ_ONLY_PERMISSIONS;
    await openOrder();

    expect(stepButtons().length).toBeGreaterThan(0);
    for (const button of stepButtons()) {
      expect(button).toBeDisabled();
      await fireEvent.press(button);
    }
    await settle();

    expect(screen.getByTestId('order-step-role-note')).toBeOnTheScreen();
    expect(writes()).toEqual([]);
  });

  it('reads and writes nothing for a member without orders.read', async () => {
    mockSelection.selectedWorkspace.permissions = ['orders.create'];

    await render(<Tree />);
    await settle();

    expect(screen.getByTestId('order-detail-host-denied')).toBeOnTheScreen();
    expect(screen.queryByTestId('order-actions')).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe.each([
  ['the deep link route', 'deepLink'],
  ['the Orders landing embed', 'landing'],
] as const)('an in-flight step is retired with its scope on %s', (_label, mountedSurface) => {
  beforeEach(() => {
    surface = mountedSurface;
    Dimensions.set(buildWindow(1280));
  });

  /** Starts a held pack on the mounted route and waits until the server has received it. */
  async function startHeldPack() {
    const gate = holdSteps();
    const view = await openOrder();
    await fireEvent.press(await screen.findByTestId('order-action-pack'));
    await waitFor(() => expect(writes()).toHaveLength(1));
    return { gate, view };
  }

  /** The landing drops its selected order when the scope changes, so the seller reopens it from the list; the deep link re-reads by itself. */
  async function showFreshOrder() {
    if (mountedSurface === 'landing') {
      await screen.findByRole('button', { name: 'Open order ORD-000301' });
      expect(screen.queryByTestId('order-actions')).toBeNull();
    } else {
      await screen.findByTestId('order-actions');
    }
  }

  /** Reopens the order from the landing list so a fresh read can be counted; the deep link has nothing to reopen. */
  async function reopenIfLanding() {
    if (mountedSurface !== 'landing') return;
    await fireEvent.press(screen.getByRole('button', { name: 'Open order ORD-000301' }));
    await screen.findByTestId('order-actions');
  }

  const SAME_SCOPE_CHANGES: [string, () => void][] = [
    [
      'a new session of the same user',
      () => {
        mockSession.data = {
          user: { id: USER_ID },
          session: { id: 'TEST-ONLY session 2', userId: USER_ID },
        };
      },
    ],
    [
      'a replaced API client',
      () => {
        apiClient = createApiClient('http://api.test', { fetch: jest.fn(serve) });
      },
    ],
    [
      'a demotion to read-only',
      () => {
        mockSelection.selectedWorkspace = {
          ...mockSelection.selectedWorkspace,
          permissions: READ_ONLY_PERMISSIONS,
        };
      },
    ],
  ];

  it.each(SAME_SCOPE_CHANGES)(
    'neither replays nor refetches for the old instance after %s, and shows a fresh order',
    async (_label, change) => {
      const { gate, view } = await startHeldPack();

      change();
      await view.rerender(<Tree />);
      await showFreshOrder();
      gate.release();
      await settle();

      expect(writePaths()).toEqual(['pack']);
      // One read for the first mount and, on the deep link, one for the fresh instance; the late answer starts none.
      expect(orderReads()).toHaveLength(mountedSurface === 'landing' ? 1 : 2);
      expect(screen.queryByTestId('order-action-success')).toBeNull();
      expect(cachedTextMatching(/"version":5/)).toEqual([]);
      await reopenIfLanding();
      expect(orderReads()).toHaveLength(2);
      expect(writePaths()).toEqual(['pack']);
      expect(screen.queryByTestId('order-action-success')).toBeNull();
    }
  );

  it('sends nothing and caches no order for a member who loses orders.read while a step is in flight', async () => {
    const { gate, view } = await startHeldPack();

    mockSelection.selectedWorkspace = { ...mockSelection.selectedWorkspace, permissions: [] };
    await view.rerender(<Tree />);
    gate.release();
    await settle();

    if (mountedSurface === 'deepLink') {
      expect(screen.getByTestId('order-detail-host-denied')).toBeOnTheScreen();
    }
    expect(screen.queryByTestId('order-actions')).toBeNull();
    expect(screen.queryByText('ORD-000301')).toBeNull();
    expect(writePaths()).toEqual(['pack']);
    expect(orderReads()).toHaveLength(1);
    expect(cachedTextMatching(/orders/)).toEqual([]);
  });

  it('shows nothing of workspace A, and keeps nothing cached for it, after a switch to a workspace that does not hold the order', async () => {
    const { gate, view } = await startHeldPack();

    mockSelection.selectedWorkspace = {
      id: WORKSPACE_B,
      name: 'TEST-ONLY B',
      permissions: WRITE_PERMISSIONS,
    };
    await view.rerender(<Tree />);
    await waitFor(() => expect(screen.queryByTestId('order-actions')).toBeNull());
    gate.release();
    await settle();

    expect(screen.queryByText('ORD-000301')).toBeNull();
    expect(screen.queryByTestId('order-action-success')).toBeNull();
    expect(writePaths()).toEqual(['pack']);
    expect(calls.some((call) => call.path.includes(WORKSPACE_B))).toBe(true);
    expect(cachedTextMatching(new RegExp(WORKSPACE_A))).toEqual([]);
    expect(cachedTextMatching(/"version":5/)).toEqual([]);
  });

  it('removes the detail while the session is revalidating and mounts a fresh one, with no replay, after it settles', async () => {
    const { gate, view } = await startHeldPack();

    mockSession.isRefetching = true;
    await view.rerender(<Tree />);
    expect(screen.queryByTestId('order-actions')).toBeNull();
    expect(
      mountedSurface === 'landing'
        ? screen.getByText('Loading orders…')
        : screen.getByTestId('order-detail-host-waiting')
    ).toBeOnTheScreen();
    gate.release();
    await settle();
    expect(orderReads()).toHaveLength(1);
    expect(cachedTextMatching(/orders/)).toEqual([]);

    mockSession.isRefetching = false;
    await view.rerender(<Tree />);
    // Revalidation of the same stable visit can reopen the selected detail (unlike a changed actor).
    // Its new opening must independently read the server; the retired write response cannot publish.
    await screen.findByTestId('order-actions');
    expect(await screen.findByLabelText('Fulfilment: Packed')).toBeOnTheScreen();
    await settle();

    expect(writePaths()).toEqual(['pack']);
    // The fresh instance reads the order once itself; that read, not the late answer, is what the cache holds.
    expect(orderReads()).toHaveLength(2);
    expect(screen.queryByTestId('order-action-success')).toBeNull();
  });

  it('starts no refetch and keeps no cache when the route unmounts before the server answers', async () => {
    const { gate, view } = await startHeldPack();

    await view.unmount();
    gate.release();
    await settle();

    expect(writePaths()).toEqual(['pack']);
    expect(orderReads()).toHaveLength(1);
    expect(cachedTextMatching(/orders/)).toEqual([]);
  });
});

it('retains no private submitted search cache metadata or late request during session revalidation', async () => {
  surface = 'landing';
  Dimensions.set(buildWindow(1280));
  mockSelection.selectedWorkspace.permissions = [...WRITE_PERMISSIONS, 'inbox.read'];
  const privateSearch = 'TEST-ONLY private customer';
  let releaseSearch: (response: Response) => void = () => undefined;
  heldSearch = new Promise<Response>((resolve) => {
    releaseSearch = resolve;
  });
  const view = await render(<Tree />);
  await screen.findByRole('button', { name: 'Open order ORD-000301' });
  await fireEvent.changeText(screen.getByLabelText('Search orders'), privateSearch);
  await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
  await waitFor(() =>
    expect(calls.filter((call) => call.path.endsWith('/orders/search'))).toHaveLength(1)
  );
  expect(cachedTextMatching(new RegExp(privateSearch))).not.toEqual([]);
  expect(calls.find((call) => call.path.endsWith('/orders/search'))?.body).toContain(privateSearch);
  const orderRequestsBeforeRetirement = calls.filter((call) => /\/orders(?:\/|$)/.test(call.path));

  mockSession.isRefetching = true;
  await view.rerender(<Tree />);
  expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Search orders')).toBeNull();
  expect(screen.queryByText('ORD-000301')).toBeNull();
  const retiredResponse = Response.json({ items: [], nextCursor: null });
  const decode = jest.spyOn(retiredResponse, 'json');
  await act(async () => {
    releaseSearch(retiredResponse);
  });
  await settle();

  expect(decode).not.toHaveBeenCalled();
  expect(cachedTextMatching(/orders/)).toEqual([]);
  expect(cachedTextMatching(new RegExp(privateSearch))).toEqual([]);
  expect(calls.filter((call) => /\/orders(?:\/|$)/.test(call.path))).toEqual(
    orderRequestsBeforeRetirement
  );
});
