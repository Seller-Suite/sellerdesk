import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';

import {
  capabilityFor,
  createTransport,
  getActiveClient,
  WORKSPACE_ID,
  createWrapper,
  listedOrder,
} from '../utils/ordersRouteHarness';
import { createOrderDirectoryAuthorityFixture } from '../utils/orderDirectoryAuthorityFixture';
import { buildWindow } from '../utils/quickEditFixtures';

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
let mockSession: MockSession;
let mockSelectionReady = true;
// The latest press handler the app handed to each button, so a test can call one after its owner retires it.
const mockPresses = new Map<string, () => void>();
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => (mockSelectionReady ? { id: WORKSPACE_ID, permissions: ['orders.read'] } : null),
  getActiveClient
);
jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../utils/connectionFixture').routeConnection.proof,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: { id: '11111111-1111-4111-8111-111111111111', permissions: ['orders.read'] },
    isSelectionReady: mockSelectionReady,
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
const readySession = (): MockSession => ({
  data: { user: { id: 'stale-user' }, session: { id: 'stale-session', userId: 'stale-user' } },
  isPending: false,
  isRefetching: false,
  error: null,
});
let firstPageCursor: string | null = null;
let listStatus = 200;
let listReads = 0;

/** The pull-to-refresh handler the list handed to its scroll container, found in the rendered tree. */
function findRefreshHandler(): () => void {
  let handler: (() => void) | undefined;
  /** Walk the rendered tree for the first node that carries the handler. */
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as {
      props?: { onRefresh?: () => void };
      children?: unknown[];
    };
    if (!handler && typeof props?.onRefresh === 'function') handler = props.onRefresh;
    children?.forEach(visit);
  }
  const json = screen.toJSON();
  (Array.isArray(json) ? json : [json]).forEach(visit);
  if (!handler) throw new Error('Expected the list to expose a refresh handler.');
  return handler;
}

/** Mount the actual Orders route over the synthetic transport. */
async function setup() {
  Dimensions.set(buildWindow(390));
  const transport = createTransport({
    capability: () => capabilityFor({ permissions: ['orders.read'] }),
    list: () =>
      listStatus === 200
        ? Response.json(
            ++listReads === 1 || firstPageCursor === null
              ? { items: [listedOrder()], nextCursor: firstPageCursor }
              : {
                  items: [listedOrder('ORD-000003', '99999999-9999-4999-8999-999999999990')],
                  nextCursor: null,
                }
          )
        : Response.json(
            { error: { code: 'internal', message: 'TEST-ONLY' } },
            { status: listStatus }
          ),
    create: async () => Response.json({}, { status: 500 }),
  });
  const harness = createWrapper(transport.fetchMock);
  const view = await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(harness.Wrapper) });
  return {
    ...transport,
    rerender: async () => {
      await act(async () => mockAuthority.notify());
      await view.rerender(<OrdersRoute />);
    },
  };
}

beforeEach(() => {
  mockSession = readySession();
  mockSelectionReady = true;
  mockPresses.clear();
  firstPageCursor = null;
  listStatus = 200;
  listReads = 0;
});

const OUTAGES: [string, () => void][] = [
  ['a pending session', () => (mockSession = { ...readySession(), isPending: true })],
  [
    'an errored session',
    () => (mockSession = { ...readySession(), error: new Error('TEST-ONLY') }),
  ],
  ['workspace selection that is not ready', () => (mockSelectionReady = false)],
];

describe('callbacks retained across a readiness outage dispatch no read', () => {
  it('lets the live Back control refetch the list exactly once (positive control)', async () => {
    const { count } = await setup();
    await fireEvent.press(await screen.findByRole('button', LIST_ROW));
    await fireEvent.press(await screen.findByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    await waitFor(() => expect(count('GET', '/orders')).toBe(2));
  });

  it.each(OUTAGES)('ignores a retained detail Back after %s', async (_label, outage) => {
    const { count, rerender } = await setup();
    await fireEvent.press(await screen.findByRole('button', LIST_ROW));
    await screen.findByRole('button', { name: 'Back to orders' });
    const retainedBack = mockPresses.get('Back to orders');
    expect(retainedBack).toBeDefined();
    expect(count('GET', '/orders')).toBe(1);
    outage();
    await rerender();
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    await act(async () => retainedBack?.());
    expect(count('GET', '/orders')).toBe(1);
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
    mockSession = readySession();
    mockSelectionReady = true;
    await rerender();
    await screen.findByRole('button', { name: 'Back to orders' });
    await act(async () => retainedBack?.());
    expect(count('GET', '/orders')).toBe(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(count('GET', '/orders')).toBe(2);
  });

  it('lets the live Load more control fetch the next page exactly once (positive control)', async () => {
    firstPageCursor = 'TEST-ONLY-page-2';
    const { count } = await setup();
    await fireEvent.press(await screen.findByRole('button', { name: 'Load more orders' }));
    await waitFor(() => expect(count('GET', '/orders')).toBe(2));
  });

  it.each(OUTAGES)('ignores a retained Load more after %s', async (_label, outage) => {
    firstPageCursor = 'TEST-ONLY-page-2';
    const { count, rerender } = await setup();
    await screen.findByRole('button', { name: 'Load more orders' });
    const retainedLoadMore = mockPresses.get('Load more orders');
    expect(retainedLoadMore).toBeDefined();
    outage();
    await rerender();
    await act(async () => retainedLoadMore?.());
    expect(count('GET', '/orders')).toBe(1);
  });

  it('lets the live Try again control read once more (positive control)', async () => {
    listStatus = 500;
    const { count } = await setup();
    await screen.findByText('Could not load orders.');
    listStatus = 200;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(count('GET', '/orders')).toBe(2);
  });

  it.each(OUTAGES)('ignores a retained Try again after %s', async (_label, outage) => {
    listStatus = 500;
    const { count, rerender } = await setup();
    await screen.findByText('Could not load orders.');
    const retainedRetry = mockPresses.get('Try again');
    expect(retainedRetry).toBeDefined();
    outage();
    await rerender();
    await act(async () => retainedRetry?.());
    expect(count('GET', '/orders')).toBe(1);
  });

  it.each(OUTAGES)('ignores a retained pull-to-refresh after %s', async (_label, outage) => {
    const { count, rerender } = await setup();
    await screen.findByRole('button', LIST_ROW);
    const retainedRefresh = findRefreshHandler();
    outage();
    await rerender();
    await act(async () => retainedRefresh());
    expect(count('GET', '/orders')).toBe(1);
  });
});
