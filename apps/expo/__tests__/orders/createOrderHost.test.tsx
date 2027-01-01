import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  IDEMPOTENCY_KEY_HEADER,
  type Permission,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';
import { createOrderSubmission } from '@repo/orders';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CreateOrderHost } from '@/orders/createOrderHost';
import { createFakeConnection } from '../utils/connectionFixture';
import { createMirroredSelection, createMirroredSessionAtom } from '../utils/selectionAuthority';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const OTHER_CUSTOMER = '66666666-6666-4666-8666-666666666666';
const VARIANT = '44444444-4444-4444-8444-444444444444';
const PERMISSIONS: Permission[] = ['orders.read', 'orders.create', 'inbox.read', 'products.read'];
const GRANT: WorkspaceWriteCapabilities = {
  workspaceId: WORKSPACE,
  memberId: MEMBER,
  currency: 'INR',
  permissions: PERMISSIONS,
  canCreateOrder: true,
  canCreateProduct: false,
  canAdjustStock: false,
};
const PREFIX = '/api/workspaces/' + WORKSPACE;
let mockPermissions: Permission[];
let mockUser: string;
let mockPending: boolean;
let mockClient: object | undefined;
const currentSession = () => ({
  data: { user: { id: 'user' }, session: { id: 'session', userId: mockUser } },
  isPending: mockPending,
});
// Synthetic provider selection proof and session atom that mirror the mocks, as the canonical hook requires.
const mockSelection = createMirroredSelection(() => ({
  workspaceId: WORKSPACE,
  permissions: mockPermissions,
  userId: 'user',
  sessionId: 'session',
  client: mockClient,
}));
const mockSessionAtom = createMirroredSessionAtom(currentSession);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: WORKSPACE, permissions: mockPermissions },
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => currentSession(),
    $store: {
      atoms: {
        get session() {
          return mockSessionAtom.atom;
        },
      },
    },
  },
}));

beforeEach(() => {
  mockUser = 'user';
  mockPermissions = PERMISSIONS;
  mockPending = false;
});

// Pause a read so a scope change can race its result.
function deferred() {
  let finish!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return { finish, promise };
}

// Keep the actual capability hook, typed clients, screen, coordinator and query cache.
async function setup(
  read: (index: number) => Response | Promise<Response>,
  write?: () => Promise<Response>,
  options: { live?: boolean } = {}
) {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const onAccessLost = jest.fn();
  const connection = createFakeConnection(options.live ?? true);
  const coordinator = createOrderSubmission();
  const requests: {
    path: string;
    method: string;
    cache?: RequestCache | undefined;
    key: string | null;
    body?: BodyInit | null | undefined;
  }[] = [];
  let reads = 0;
  const transport = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    requests.push({
      path,
      method,
      cache: init?.cache,
      key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
      body: init?.body,
    });
    if (path === PREFIX + '/write-capabilities' && method === 'GET') return read(++reads);
    if (path === PREFIX + '/order-customers/search' && method === 'POST')
      return Response.json({
        items: [
          { customerId: CUSTOMER, displayName: 'TEST-ONLY Customer', phoneLast4: null },
          { customerId: OTHER_CUSTOMER, displayName: 'TEST-ONLY Other', phoneLast4: null },
        ],
        hasMore: false,
      });
    if (path === PREFIX + '/products/variants' && method === 'GET')
      return Response.json({
        items: [
          {
            id: VARIANT,
            productId: '55555555-5555-4555-8555-555555555555',
            productName: 'TEST-ONLY item',
            label: null,
            sku: null,
            currency: 'INR',
            salePriceMinor: 900,
            taxBasisPoints: 0,
            onHand: 3,
            reserved: 0,
            available: 3,
            version: 1,
          },
        ],
        cursor: null,
      });
    if (path === PREFIX + '/orders' && method === 'POST' && write) return write();
    throw new Error('Unexpected test request');
  });
  const client = createApiClient('https://api.test', { fetch: transport });
  // Re-render the same visit with a replaced client or a new opening.
  function view(openId = 'visit', api = client) {
    mockClient = api;
    return (
      <QueryClientProvider client={queries}>
        <ApiClientProvider client={api}>
          <CreateOrderHost
            openId={openId}
            coordinator={coordinator}
            connection={connection.proof}
            onAccessLost={onAccessLost}
          />
        </ApiClientProvider>
      </QueryClientProvider>
    );
  }
  const result = await render(view());
  return {
    requests,
    connection,
    coordinator,
    client,
    onAccessLost,
    change: (id = 'visit') => result.rerender(view(id)),
    replaceClient: () =>
      result.rerender(view('visit', createApiClient('https://api.test', { fetch: transport }))),
  };
}

// Reach the write control using only visible user actions.
async function review() {
  await fireEvent.changeText(await screen.findByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + CUSTOMER));
  await fireEvent.press(await screen.findByTestId('product-picker-variant-' + VARIANT));
  await fireEvent.press(screen.getByTestId('order-fulfilment-method-pickup'));
  await fireEvent.changeText(screen.getByTestId('draft-shipping'), '0');
  await fireEvent.press(screen.getByTestId('draft-review'));
}

it.each(['session', 'permissions', 'pending'])(
  'makes no request without current local scope %s',
  async (reason) => {
    if (reason === 'session') mockUser = 'other';
    if (reason === 'permissions') mockPermissions = ['orders.create'];
    if (reason === 'pending') mockPending = true;
    const { requests } = await setup(() => Response.json(GRANT));
    expect(requests).toHaveLength(0);
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  }
);

it.each([
  { canCreateOrder: false },
  { currency: null },
  { currency: 'USD' },
  { workspaceId: MEMBER },
  { permissions: ['orders.create'] },
])('fails closed when proof is invalid or disabled %j', async (change) => {
  const { requests, onAccessLost } = await setup(() => Response.json({ ...GRANT, ...change }));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    path: PREFIX + '/write-capabilities',
  });
});

it('reads nothing and never opens an editor while the connection is unknown, as on native', async () => {
  const { requests, onAccessLost } = await setup(() => Response.json(GRANT), undefined, {
    live: false,
  });
  expect(requests).toHaveLength(0);
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(onAccessLost).not.toHaveBeenCalled();
});

it('does not render before proof and retires an editor if the API client changes', async () => {
  const pending = deferred();
  const { replaceClient, requests, onAccessLost } = await setup(() => pending.promise);
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  await act(async () => pending.finish(Response.json(GRANT)));
  expect(await screen.findByTestId('manual-order-draft')).toBeOnTheScreen();
  await replaceClient();
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(onAccessLost).toHaveBeenCalledTimes(1);
  expect(requests).toHaveLength(1);
});

it.each(['session', 'permission', 'member', 'gate', 'denied'])(
  'never posts after %s loss during the pre-dispatch read',
  async (reason) => {
    const pending = deferred();
    const { change, requests } = await setup((n) =>
      n === 1 ? Response.json(GRANT) : pending.promise
    );
    await review();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(screen.getByText('Checking order access…')).toBeOnTheScreen();
    if (reason === 'session') mockPending = true;
    if (reason === 'permission') mockPermissions = ['orders.read'];
    await change();
    await act(async () =>
      pending.finish(
        reason === 'denied'
          ? Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
          : Response.json({
              ...GRANT,
              memberId: reason === 'member' ? CUSTOMER : MEMBER,
              canCreateOrder: reason !== 'gate',
            })
      )
    );
    await waitFor(() => expect(screen.queryByTestId('manual-order-draft')).toBeNull());
    expect(requests.some((r) => r.path.endsWith('/orders'))).toBe(false);
  }
);

it('refreshes on each explicit action and replays only the same immutable order request', async () => {
  const write = jest.fn(async () => {
    throw new Error('TEST-ONLY ambiguous');
  });
  const { requests } = await setup(() => Response.json(GRANT), write);
  await review();
  expect(write).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await fireEvent.press(await screen.findByTestId('draft-retry'));
  await screen.findByTestId('draft-retry');
  expect(requests.slice(3).map((r) => r.path.slice(PREFIX.length))).toEqual([
    '/write-capabilities',
    '/orders',
    '/write-capabilities',
    '/orders',
  ]);
  expect(requests[4]?.key).toBeTruthy();
  expect(requests[4]).toEqual(requests[6]);
  expect(write).toHaveBeenCalledTimes(2);
});

it('retires a denied retry and carries only the reconciliation block through a fresh visit', async () => {
  const write = jest.fn(async () => {
    throw new Error('TEST-ONLY lost response');
  });
  const { requests, change, onAccessLost } = await setup(
    (n) => Response.json({ ...GRANT, canCreateOrder: n !== 3 }),
    write
  );
  await review();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await fireEvent.press(await screen.findByTestId('draft-retry'));
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('draft-retry')).toBeNull();
  expect(screen.queryByTestId('draft-receipt')).toBeNull();
  await change('second');
  await fireEvent.changeText(await screen.findByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + CUSTOMER));
  expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
  expect(requests.filter((request) => request.path.endsWith('/orders'))).toHaveLength(1);
  expect(write).toHaveBeenCalledTimes(1);
});

it('does not deliver an old visit grant after opening a replacement', async () => {
  const pending = deferred();
  const { requests, change, onAccessLost } = await setup((n) =>
    n === 1 ? pending.promise : Response.json({ ...GRANT, canCreateOrder: false })
  );
  await waitFor(() => expect(requests).toHaveLength(1));
  await change('replacement');
  await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
  await act(async () => pending.finish(Response.json(GRANT)));
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  expect(requests).toHaveLength(2);
});

// Search and choose a saved customer through the visible picker.
async function chooseCustomer(customerId: string) {
  await fireEvent.changeText(await screen.findByTestId('customer-picker-input'), 'Test');
  await fireEvent.press(screen.getByTestId('customer-picker-submit'));
  await fireEvent.press(await screen.findByTestId('customer-picker-result-' + customerId));
}

// Lose and regain readiness for the same caller opening, as after a pending or errored session.
async function remountSameOpening(change: () => Promise<void>) {
  mockPending = true;
  await change();
  expect(screen.queryByTestId('manual-order-draft')).toBeNull();
  mockPending = false;
  await change();
}

// Leave an unknown first order attempt for the first customer, then lose host readiness.
async function leaveUnknownAttempt() {
  const write = jest.fn(async () => {
    throw new Error('TEST-ONLY lost response');
  });
  const harness = await setup(() => Response.json(GRANT), write);
  await review();
  await fireEvent.press(screen.getByTestId('draft-create'));
  await screen.findByTestId('draft-retry');
  await remountSameOpening(harness.change);
  return { ...harness, write };
}

// Open the original customer's recovery visit in the same opening, as the verifying owner would.
function openOriginalCustomer(harness: Awaited<ReturnType<typeof leaveUnknownAttempt>>) {
  return harness.coordinator.open(
    harness.client,
    {
      sessionId: 'session',
      userId: 'user',
      workspaceId: WORKSPACE,
      openId: 'visit',
      permissions: PERMISSIONS,
      customerId: CUSTOMER,
      selectionId: 'verify',
      writeAccess: true,
    },
    () => 'TEST-ONLY-verifier-key'
  );
}

it('blocks another customer after readiness is lost and regained with an unknown order', async () => {
  const harness = await leaveUnknownAttempt();
  await chooseCustomer(OTHER_CUSTOMER);
  expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
  expect(screen.queryByTestId('draft-create')).toBeNull();
  expect(harness.write).toHaveBeenCalledTimes(1);
  expect(harness.requests.filter((request) => request.path.endsWith('/orders'))).toHaveLength(1);
});

it('allows a new explicit order only after the original customer verifies nothing was created', async () => {
  const harness = await leaveUnknownAttempt();
  await chooseCustomer(OTHER_CUSTOMER);
  expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
  await remountSameOpening(harness.change);
  openOriginalCustomer(harness).reconcile('verifiedNotCreated');
  expect(harness.write).toHaveBeenCalledTimes(1);
  await remountSameOpening(harness.change);
  await review();
  expect(harness.write).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId('draft-create'));
  await waitFor(() => expect(harness.write).toHaveBeenCalledTimes(2));
  const keys = harness.requests.filter((r) => r.path.endsWith('/orders')).map((r) => r.key);
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
});

it('blocks every customer in the opening after the original outcome is verified created', async () => {
  const harness = await leaveUnknownAttempt();
  openOriginalCustomer(harness).reconcile('verifiedCreated');
  for (const customerId of [OTHER_CUSTOMER, CUSTOMER]) {
    await remountSameOpening(harness.change);
    await chooseCustomer(customerId);
    expect(
      await screen.findByText(/order was already created from this opening/i)
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
  }
  expect(harness.write).toHaveBeenCalledTimes(1);
});
