import { createApiClient } from '@repo/api-client';
import { IDEMPOTENCY_KEY_PATTERN } from '@repo/contracts';
import { createOrderSubmission } from '@repo/orders';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions, Platform } from 'react-native';
import type { ComponentType, PropsWithChildren } from 'react';

import OrdersRoute from '@/app/(workspace)/orders';
import { OrdersWithCreateOrder } from '@/orders/createOrderEntry/createOrderEntry';
import { getCreateOrderOwner } from '@/orders/createOrderEntry/utils';

import {
  CUSTOMER_ID,
  OTHER_CUSTOMER_ID,
  OTHER_WORKSPACE_ID,
  PERMISSIONS,
  WORKSPACE_ID,
  capabilityFor,
  chooseCustomer,
  createTransport,
  createWrapper,
  createdOrderBody,
  getActiveClient,
  listedOrder,
  reviewDraft,
  type RouteState,
} from '../../utils/ordersRouteHarness';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { routeConnection, createFakeConnection } from '../../utils/connectionFixture';
import { createMirroredSelection, createMirroredSessionAtom } from '../../utils/selectionAuthority';
import { buildWindow } from '../../utils/quickEditFixtures';

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
let mockWorkspace: { id: string; permissions: string[] };
let mockSession: MockSession;
let mockSelectionReady = true;
// The latest press handler the app handed to each button, so a test can call one after its owner retires it.
const mockPresses = new Map<string, () => void>();
// Synthetic provider selection proof and session atom that mirror the mocks, as the canonical hook requires.
const mockSelection = createMirroredSelection(() => ({
  workspaceId: mockWorkspace.id,
  permissions: mockWorkspace.permissions,
  userId: mockSession.data?.user.id,
  sessionId: mockSession.data?.session.id,
  client: getActiveClient(),
}));
const mockSessionAtom = createMirroredSessionAtom(() => mockSession);
const mockRoot = createRootSessionProofFixture(() => mockSession);
// Native read-only directory proof is independent of the manual editor's browser-only connection gate.
const mockNativeDirectory = createFakeConnection();
jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeDirectory.proof,
}));
function withRoot(Wrapper: ComponentType<PropsWithChildren>) {
  return function RootWrapper({ children }: PropsWithChildren) {
    return (
      <Wrapper>
        <mockRoot.Wrapper>{children}</mockRoot.Wrapper>
      </Wrapper>
    );
  };
}
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockSessionAtom.atom;
        },
      },
    },
  },
}));
// The shipped mount is hard-false (proved in ordersRouteHardOff); this suite turns it on to exercise the guarded flow.
jest.mock('@/orders/createOrderEntry/constants', () => ({
  ...jest.requireActual('@/orders/createOrderEntry/constants'),
  MANUAL_ORDER_CREATE_MOUNT_ENABLED: true,
}));
// The browser proof is exercised in connection.test; the mounted route reads a controllable synthetic one.
jest.mock('@/orders/createOrderEntry/connection', () => ({
  ...jest.requireActual('@/orders/createOrderEntry/connection'),
  createOrderConnectionProof: jest.requireActual('../../utils/connectionFixture').routeConnection
    .proof,
}));
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Button: (props: { label?: string; onPress?: () => void }) => {
      if (props.label && props.onPress) mockPresses.set(props.label, props.onPress);
      return <actual.Button {...props} />;
    },
  };
});

const LIST_ROW = { name: 'Open order ORD-000001' };
const CREATE_ENTRY = { name: 'Create order' };
const BACK = { name: 'Back to orders' };
let userCounter = 0;
let mockUserId = '';
let capability: ReturnType<RouteState['capability']> = capabilityFor();
let listed = [listedOrder()];
let create: () => Promise<Response>;

/** A ready session for the unique test user; the same session carries its own user id. */
function sessionFor(sessionId = 'session-1', userId = mockUserId): MockSession {
  return {
    data: { user: { id: userId }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
}

/** Mount the actual Orders route over the synthetic transport at the given window width. */
async function setup(width = 1280) {
  Dimensions.set(buildWindow(width));
  const transport = createTransport({
    capability: () => (capability instanceof Response ? capability.clone() : capability),
    list: () => listed,
    create: () => create(),
  });
  const harness = createWrapper(transport.fetchMock);
  let view = await render(<OrdersRoute />, { wrapper: withRoot(harness.Wrapper) });
  const rerender = () => view.rerender(<OrdersRoute />);
  /** Remount the route from scratch, as after navigating away and back. */
  async function remount() {
    await view.unmount();
    view = await render(<OrdersRoute />, { wrapper: withRoot(harness.Wrapper) });
  }
  const orderPosts = () =>
    transport.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/orders'));
  return { ...transport, ...harness, rerender, remount, orderPosts };
}

/** Open the manual order editor from the landing using only the visible entry. */
async function openEditor() {
  await fireEvent.press(await screen.findByRole('button', CREATE_ENTRY));
  await screen.findByTestId('manual-order-draft');
}

beforeEach(() => {
  routeConnection.setLive(true);
  mockNativeDirectory.setLive(true);
  userCounter += 1;
  mockUserId = `route-user-${userCounter}`;
  mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] };
  mockSession = sessionFor();
  mockSelectionReady = true;
  mockPresses.clear();
  capability = capabilityFor({ canCreateOrder: true });
  listed = [listedOrder()];
  create = async () => Response.json(createdOrderBody(), { status: 201 });
});

it('mounts the guarded entry as the actual Orders route', () => {
  expect(OrdersRoute).toBe(OrdersWithCreateOrder);
});

describe('default-off and unauthorized states', () => {
  it('shows no entry and sends no write when the server gate is off', async () => {
    capability = capabilityFor({ canCreateOrder: false });
    const { count } = await setup();
    await screen.findByRole('button', LIST_ROW);
    await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(2));
    expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
    expect(count('POST', '/orders')).toBe(0);
  });

  it('shows the entry when the same synthetic server enables the gate', async () => {
    const { count } = await setup();
    expect(await screen.findByRole('button', CREATE_ENTRY)).toBeOnTheScreen();
    expect(count('GET', '/write-capabilities')).toBe(2);
  });

  it.each(['orders.create', 'orders.read', 'inbox.read', 'products.read'])(
    'does not read create capability without %s and only admits the directory with orders.read',
    async (missing) => {
      mockWorkspace = {
        id: WORKSPACE_ID,
        permissions: PERMISSIONS.filter((permission) => permission !== missing),
      };
      capability = capabilityFor({
        permissions: PERMISSIONS.filter((permission) => permission !== missing),
      });
      const { count } = await setup();
      if (missing === 'orders.read') await screen.findByRole('alert');
      else await screen.findByRole('button', LIST_ROW);
      expect(count('GET', '/write-capabilities')).toBe(missing === 'orders.read' ? 0 : 1);
      expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
    }
  );

  it.each([
    ['an unsupported currency', () => capabilityFor({ canCreateOrder: true, currency: 'USD' })],
    [
      'another workspace',
      () => capabilityFor({ canCreateOrder: true, workspaceId: OTHER_WORKSPACE_ID }),
    ],
    ['a missing currency', () => capabilityFor({ canCreateOrder: true, currency: null })],
  ])(
    'withholds the directory and entry for an invalid current member capability with %s',
    async (_label, build) => {
      capability = build();
      const { count } = await setup();
      await screen.findByText('Could not verify order access.');
      await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(1));
      expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
      expect(count('GET', '/orders')).toBe(0);
      expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
    }
  );

  it.each([401, 403, 404])(
    'withholds the directory and entry for an authoritative %i membership refusal',
    async (status) => {
      capability = Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status });
      const { count } = await setup();
      await screen.findByText('Order access changed. Reopen the workspace and try again.');
      await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(1));
      expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
      expect(count('GET', '/orders')).toBe(0);
      expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
      expect(count('POST', '/orders')).toBe(0);
    }
  );

  it.each(['USD', null] as const)(
    'allows read-only orders with a canonical %s currency and no create gate',
    async (currency) => {
      capability = capabilityFor({ currency, canCreateOrder: false });
      const { count } = await setup();
      await screen.findByRole('button', LIST_ROW);
      await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(2));
      expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
      expect(count('POST', '/orders')).toBe(0);
    }
  );

  it.each([
    ['a pending session', () => ({ ...sessionFor(), isPending: true }), false],
    [
      'an errored session',
      () => ({ ...sessionFor(), error: new Error('TEST-ONLY session') }),
      false,
    ],
    [
      'a session whose user does not match its record',
      () => ({
        ...sessionFor(),
        data: { user: { id: mockUserId }, session: { id: 'session-1', userId: 'someone-else' } },
      }),
      false,
    ],
  ])('reads no capability and shows no entry for %s', async (_label, build) => {
    mockSession = build();
    const { count } = await setup();
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
    expect(count('GET', '/write-capabilities')).toBe(0);
    expect(count('POST', '/orders')).toBe(0);
  });
});

describe('enabled flow', () => {
  it.each([
    ['desktop', 1280],
    ['narrow', 390],
  ])(
    'creates one order once with a fresh key on %s, then refetches the landing',
    async (_label, width) => {
      const { count, orderPosts } = await setup(width);
      await screen.findByRole('button', LIST_ROW);
      expect(count('GET', '/orders')).toBe(1);
      await openEditor();
      expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
      expect(screen.queryByTestId('customer-picker-guest')).toBeNull();
      await reviewDraft();
      await fireEvent.press(screen.getByTestId('draft-create'));
      expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
      expect(screen.getByText('ORD-000002')).toBeOnTheScreen();
      const posts = orderPosts();
      expect(posts).toHaveLength(1);
      expect(posts[0]?.key).toMatch(IDEMPOTENCY_KEY_PATTERN);
      const body = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
      expect(body.customerId).toBe(CUSTOMER_ID);
      expect(Object.keys(body).filter((key) => /pay|stock|guest|status/i.test(key))).toEqual([]);
      listed = [listedOrder(), listedOrder('ORD-000002', '88888888-8888-4888-8888-888888888888')];
      await fireEvent.press(screen.getByRole('button', BACK));
      expect(
        await screen.findByRole('button', { name: 'Open order ORD-000002' })
      ).toBeOnTheScreen();
      expect(count('GET', '/orders')).toBe(2);
      expect(orderPosts()).toHaveLength(1);
    }
  );

  it('opens a fresh empty editor after a completed opening and creates with a different key', async () => {
    const { orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await screen.findByTestId('draft-receipt');
    await fireEvent.press(screen.getByRole('button', BACK));
    await openEditor();
    expect(screen.queryByText(/already created/i)).toBeNull();
    expect(screen.getByText('Select a saved customer to add items.')).toBeOnTheScreen();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await screen.findByTestId('draft-receipt');
    const keys = orderPosts().map((post) => post.key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('gives every opening a unique opaque id that carries no tenant or user identifier', async () => {
    const real = createOrderSubmission();
    const ids: string[] = [];
    const spy: ReturnType<typeof createOrderSubmission> = {
      open: (client, scope, generateKey) => {
        ids.push(scope.openId);
        return real.open(client, scope, generateKey);
      },
    };
    Dimensions.set(buildWindow(1280));
    const transport = createTransport({
      capability: () => capability,
      list: () => listed,
      create: () => create(),
    });
    const harness = createWrapper(transport.fetchMock);
    await render(<OrdersWithCreateOrder owner={spy} />, { wrapper: withRoot(harness.Wrapper) });
    for (let opening = 0; opening < 3; opening += 1) {
      await openEditor();
      await chooseCustomer();
      await fireEvent.press(screen.getByRole('button', BACK));
      await screen.findByRole('button', CREATE_ENTRY);
    }
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id).toMatch(/^order-open-.{16,}$/);
      expect(id).not.toContain(WORKSPACE_ID);
      expect(id).not.toContain(mockUserId);
    }
  });

  it('re-verifies the gate before writing and stops, with no write, if it was turned off', async () => {
    const { count, orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    capability = capabilityFor({ canCreateOrder: false });
    await fireEvent.press(screen.getByTestId('draft-create'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Order creation is no longer available for this workspace.'
    );
    expect(orderPosts()).toHaveLength(0);
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    await fireEvent.press(screen.getByRole('button', BACK));
    await screen.findByRole('button', LIST_ROW);
    await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(6));
    expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
  });
});

describe('uncertain outcome and reconciliation', () => {
  /** An order request whose response is lost: the outcome is unknown, not failed. */
  async function leaveUnknownAttempt(width = 1280) {
    let calls = 0;
    create = async () => {
      calls += 1;
      if (calls === 1) throw new Error('TEST-ONLY lost response');
      return Response.json(createdOrderBody(), { status: 201 });
    };
    const harness = await setup(width);
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await screen.findByTestId('draft-retry');
    expect(harness.orderPosts()).toHaveLength(1);
    return harness;
  }

  it('replays only the same request on retry with the same key and no edited payload', async () => {
    const { orderPosts } = await leaveUnknownAttempt();
    await fireEvent.press(screen.getByTestId('draft-retry'));
    expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
    const [first, second] = orderPosts();
    expect(orderPosts()).toHaveLength(2);
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toBe(first?.body);
  });

  it('keeps the original customer blocked after Back, a route remount and a session change', async () => {
    const harness = await leaveUnknownAttempt();
    await fireEvent.press(screen.getByRole('button', BACK));
    await screen.findByRole('button', LIST_ROW);
    await openEditor();
    await chooseCustomer();
    expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    await harness.remount();
    await openEditor();
    await chooseCustomer();
    expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
    mockSession = sessionFor('session-2');
    await harness.rerender();
    await screen.findByRole('button', LIST_ROW);
    await openEditor();
    await chooseCustomer();
    expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    expect(harness.orderPosts()).toHaveLength(1);
  });

  it('blocks every other customer in the same opening across a readiness outage', async () => {
    const harness = await leaveUnknownAttempt();
    mockSession = { ...sessionFor(), isPending: true };
    await harness.rerender();
    expect(screen.getByText('Checking order access…')).toBeOnTheScreen();
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    mockSession = sessionFor();
    await harness.rerender();
    await chooseCustomer(OTHER_CUSTOMER_ID);
    expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    expect(harness.orderPosts()).toHaveLength(1);
  });

  it('allows a new explicit order only after independent verification of the original customer', async () => {
    const harness = await leaveUnknownAttempt();
    await fireEvent.press(screen.getByRole('button', BACK));
    const verifier = getCreateOrderOwner().open(
      createApiClient('http://api.test', { fetch: jest.fn() }),
      {
        sessionId: 'session-1',
        userId: mockUserId,
        workspaceId: WORKSPACE_ID,
        openId: 'test-verifier-opening',
        permissions: PERMISSIONS,
        customerId: CUSTOMER_ID,
        selectionId: 'verify',
        writeAccess: true,
      },
      () => 'TEST-ONLY-verifier-key'
    );
    expect(verifier.getState().status).toBe('reconciliationRequired');
    expect(harness.orderPosts()).toHaveLength(1);
    verifier.reconcile('verifiedNotCreated');
    expect(harness.orderPosts()).toHaveLength(1);
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
    const keys = harness.orderPosts().map((post) => post.key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('does not let a late result or press after Back send a second write', async () => {
    let finish: (response: Response) => void = () => undefined;
    create = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    const { orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await waitFor(() => expect(orderPosts()).toHaveLength(1));
    await fireEvent.press(screen.getByRole('button', BACK));
    await act(async () => finish(Response.json(createdOrderBody(), { status: 201 })));
    await screen.findByRole('button', LIST_ROW);
    expect(screen.queryByTestId('draft-receipt')).toBeNull();
    await openEditor();
    await chooseCustomer();
    expect(await screen.findByText(/Verify the previous order/)).toBeOnTheScreen();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    expect(orderPosts()).toHaveLength(1);
  });
});

describe('scope changes retire the opening for good', () => {
  it.each([
    ['session', () => (mockSession = sessionFor('session-2')), () => (mockSession = sessionFor())],
    [
      'permission',
      () => (mockWorkspace = { id: WORKSPACE_ID, permissions: ['orders.read', 'inbox.read'] }),
      () => (mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] }),
    ],
    [
      'workspace',
      () => (mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...PERMISSIONS] }),
      () => (mockWorkspace = { id: WORKSPACE_ID, permissions: [...PERMISSIONS] }),
    ],
    [
      'user',
      () => (mockSession = sessionFor('session-1', `${mockUserId}-other`)),
      () => (mockSession = sessionFor()),
    ],
  ])(
    'closes the editor and sends no write after a %s change, even if it is restored',
    async (_label, change, restore) => {
      const { rerender, orderPosts } = await setup();
      await openEditor();
      await reviewDraft();
      change();
      await rerender();
      await waitFor(() => expect(screen.queryByTestId('manual-order-draft')).toBeNull());
      expect(screen.queryByRole('button', BACK)).toBeNull();
      expect(screen.queryByTestId('draft-create')).toBeNull();
      restore();
      await rerender();
      await screen.findByRole('button', LIST_ROW);
      expect(screen.queryByTestId('manual-order-draft')).toBeNull();
      expect(orderPosts()).toHaveLength(0);
    }
  );

  it('closes the editor and sends no write after the API client is replaced', async () => {
    const { rerender, replaceClient, orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    replaceClient();
    await rerender();
    await waitFor(() => expect(screen.queryByTestId('manual-order-draft')).toBeNull());
    expect(screen.queryByRole('button', BACK)).toBeNull();
    expect(screen.queryByTestId('draft-create')).toBeNull();
    expect(orderPosts()).toHaveLength(0);
  });

  it('never posts when the session is lost during the pre-dispatch capability read', async () => {
    let reads = 0;
    let finish: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const transport = createTransport({
      capability: () => (++reads > 3 ? pending : capability),
      list: () => listed,
      create: () => create(),
    });
    const harness = createWrapper(transport.fetchMock);
    Dimensions.set(buildWindow(390));
    const view = await render(<OrdersRoute />, { wrapper: withRoot(harness.Wrapper) });
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await waitFor(() => expect(transport.count('GET', '/write-capabilities')).toBe(4));
    mockSession = sessionFor('session-2');
    await view.rerender(<OrdersRoute />);
    await act(async () => finish(Response.json(capability)));
    await waitFor(() => expect(screen.queryByTestId('manual-order-draft')).toBeNull());
    expect(transport.count('POST', '/orders')).toBe(0);
  });
});

describe('retained callbacks', () => {
  it('ignores a Create order press retained from a retired scope', async () => {
    const { count, rerender } = await setup();
    await screen.findByRole('button', CREATE_ENTRY);
    const retired = mockPresses.get('Create order');
    expect(retired).toBeDefined();
    mockWorkspace = { id: OTHER_WORKSPACE_ID, permissions: [...PERMISSIONS] };
    capability = capabilityFor({ workspaceId: OTHER_WORKSPACE_ID });
    await rerender();
    await act(async () => retired?.());
    await screen.findByRole('button', LIST_ROW);
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    expect(screen.queryByRole('button', BACK)).toBeNull();
    expect(count('POST', '/orders')).toBe(0);
  });

  it('ignores a Back press retained from an earlier opening while a newer one is open', async () => {
    await setup();
    await openEditor();
    const retiredBack = mockPresses.get('Back to orders');
    expect(retiredBack).toBeDefined();
    await fireEvent.press(screen.getByRole('button', BACK));
    await openEditor();
    await act(async () => retiredBack?.());
    expect(screen.getByTestId('manual-order-draft')).toBeOnTheScreen();
    expect(screen.getByRole('button', BACK)).toBeOnTheScreen();
  });
});

describe('physical connection gate', () => {
  let platform: { restore: () => void } | undefined;
  /** Present the runtime as a browser or a native app; the connection itself is the synthetic fixture. */
  function runAs(os: 'web' | 'ios') {
    platform?.restore();
    platform = jest.replaceProperty(Platform, 'OS', os);
  }
  afterEach(() => {
    platform?.restore();
    platform = undefined;
  });

  it.each([
    ['desktop', 1280],
    ['narrow', 390],
  ])('titles the opening and keeps Back reachable on %s', async (_label, width) => {
    await setup(width);
    await openEditor();
    expect(screen.getByRole('header', { name: 'Create order' })).toBeOnTheScreen();
    expect(screen.getByRole('button', BACK)).toBeOnTheScreen();
    expect(screen.getByTestId('manual-order-draft')).toBeOnTheScreen();
  });

  it('says creation is web-only on native and performs only read-only directory membership', async () => {
    runAs('ios');
    routeConnection.setLive(false);
    const { count } = await setup();
    await screen.findByRole('button', LIST_ROW);
    expect(await screen.findByTestId('create-order-notice')).toHaveTextContent(
      /available on the web app/
    );
    expect(screen.queryByRole('button', CREATE_ENTRY)).toBeNull();
    expect(count('GET', '/write-capabilities')).toBe(1);
    expect(count('POST', '/orders')).toBe(0);
  });

  it('shows an offline notice on web and offers the entry again once connected', async () => {
    runAs('web');
    routeConnection.setLive(false);
    const { count } = await setup();
    expect(
      await screen.findByText('Waiting for a connection to verify order access.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
    expect(count('GET', '/orders')).toBe(0);
    expect(count('GET', '/write-capabilities')).toBe(0);
    await act(async () => routeConnection.setLive(true));
    expect(await screen.findByRole('button', CREATE_ENTRY)).toBeOnTheScreen();
    expect(screen.queryByTestId('create-order-notice')).toBeNull();
  });

  it('keeps the draft and sends nothing while offline, then verifies afresh before the one write', async () => {
    const { count, orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    const reads = count('GET', '/write-capabilities');
    await act(async () => routeConnection.setLive(false));
    expect(await screen.findByTestId('draft-offline')).toBeOnTheScreen();
    expect(screen.getByTestId('manual-order-draft')).toBeOnTheScreen();
    expect(screen.getByTestId('draft-create')).toBeDisabled();
    await act(async () => mockPresses.get('Create order at current prices')?.());
    expect(orderPosts()).toHaveLength(0);
    expect(count('GET', '/write-capabilities')).toBe(reads);
    await act(async () => routeConnection.setLive(true));
    await waitFor(() => expect(screen.queryByTestId('draft-offline')).toBeNull());
    await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(reads + 1));
    await fireEvent.press(screen.getByTestId('draft-create'));
    expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
    expect(orderPosts()).toHaveLength(1);
    expect(count('GET', '/write-capabilities')).toBe(reads + 2);
  });

  it('never posts when the connection flaps (offline then online) during the pre-dispatch read', async () => {
    let reads = 0;
    let finish: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const transport = createTransport({
      capability: () => (++reads > 3 ? pending : capability),
      list: () => listed,
      create: () => create(),
    });
    const harness = createWrapper(transport.fetchMock);
    await render(<OrdersRoute />, { wrapper: withRoot(harness.Wrapper) });
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await waitFor(() => expect(transport.count('GET', '/write-capabilities')).toBe(4));
    await act(async () => routeConnection.flap());
    await act(async () => finish(Response.json(capability)));
    await waitFor(() => expect(screen.queryByTestId('draft-create')).toBeNull());
    expect(transport.count('POST', '/orders')).toBe(0);
  });

  it('retains an unknown outcome instead of exposing a receipt after a dispatched write loses connection proof', async () => {
    let finish: (response: Response) => void = () => undefined;
    create = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    const { orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await waitFor(() => expect(orderPosts()).toHaveLength(1));
    await act(async () => routeConnection.setLive(false));
    await act(async () => finish(Response.json(createdOrderBody(), { status: 201 })));
    expect(await screen.findByTestId('draft-retry')).toBeDisabled();
    expect(screen.queryByTestId('draft-receipt')).toBeNull();
    expect(orderPosts()).toHaveLength(1);
  });

  it('blocks the same-request retry while offline and replays the same key once reconnected', async () => {
    let calls = 0;
    create = async () => {
      calls += 1;
      if (calls === 1) throw new Error('TEST-ONLY lost response');
      return Response.json(createdOrderBody(), { status: 201 });
    };
    const { count, orderPosts } = await setup();
    await openEditor();
    await reviewDraft();
    await fireEvent.press(screen.getByTestId('draft-create'));
    await screen.findByTestId('draft-retry');
    const reads = count('GET', '/write-capabilities');
    await act(async () => routeConnection.setLive(false));
    expect(await screen.findByTestId('draft-offline')).toBeOnTheScreen();
    expect(screen.getByTestId('draft-retry')).toBeDisabled();
    await act(async () => mockPresses.get('Retry same request')?.());
    expect(orderPosts()).toHaveLength(1);
    await act(async () => routeConnection.setLive(true));
    await waitFor(() => expect(count('GET', '/write-capabilities')).toBe(reads + 1));
    await fireEvent.press(screen.getByTestId('draft-retry'));
    expect(await screen.findByTestId('draft-receipt')).toBeOnTheScreen();
    const [first, second] = orderPosts();
    expect(orderPosts()).toHaveLength(2);
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toBe(first?.body);
  });
});
