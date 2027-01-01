import type { Permission } from '@repo/contracts';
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
  PERMISSIONS,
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
let mockPermissions: Permission[];
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => ({ id: WORKSPACE_ID, permissions: mockPermissions }),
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
    selectedWorkspace: { id: '11111111-1111-4111-8111-111111111111', permissions: mockPermissions },
    isSelectionReady: true,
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

const LIST_ROW = { name: 'Open order ORD-000001' };
const readySession = (): MockSession => ({
  data: {
    user: { id: 'coherent-user' },
    session: { id: 'coherent-session', userId: 'coherent-user' },
  },
  isPending: false,
  isRefetching: false,
  error: null,
});
const WIDTHS = [
  ['desktop', 1280],
  ['narrow', 390],
] as const;
let searchRows: ReturnType<typeof listedOrder>[] = [];
let listReads: (() => Response | Promise<Response>) | undefined;

/** Mount the actual Orders route over the synthetic transport at the given window width. */
async function setup(width: number) {
  Dimensions.set(buildWindow(width));
  const transport = createTransport({
    capability: () => capabilityFor({ permissions: mockPermissions }),
    list: () => listReads?.() ?? [listedOrder()],
    create: async () => Response.json({}, { status: 500 }),
    search: () => searchRows,
  });
  const harness = createWrapper(transport.fetchMock);
  const view = await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(harness.Wrapper) });
  return {
    ...transport,
    rerender: async () => {
      await act(async () => mockAuthority.notify());
      await view.rerender(<OrdersRoute />);
    },
    searches: () => transport.count('POST', '/orders/search'),
    lists: () => transport.count('GET', '/orders'),
  };
}

/** A handler the rendered list or its search field handed to the native host, found in the tree. */
function findHandler(prop: 'onRefresh' | 'onSubmitEditing'): () => void {
  let handler: (() => void) | undefined;
  /** Walk the rendered tree for the first node that carries the handler. */
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as { props?: Record<string, unknown>; children?: unknown[] };
    const candidate = props?.[prop];
    if (!handler && typeof candidate === 'function') handler = candidate as () => void;
    children?.forEach(visit);
  }
  const json = screen.toJSON();
  (Array.isArray(json) ? json : [json]).forEach(visit);
  if (!handler) throw new Error(`Expected the landing to expose ${prop}.`);
  return handler;
}

beforeEach(() => {
  mockSession = readySession();
  mockPermissions = ['orders.read'];
  searchRows = [];
  listReads = undefined;
});

describe.each(WIDTHS)('landing session coherence on %s', (_label, width) => {
  it('hides rows during revalidation, ignores retained handlers, then reads once fresh', async () => {
    const { lists, searches, rerender } = await setup(width);
    await screen.findByRole('button', LIST_ROW);
    await fireEvent.changeText(screen.getByLabelText('Search orders'), 'kurta');
    const retainedRefresh = findHandler('onRefresh');
    const retainedSubmit = findHandler('onSubmitEditing');
    expect(lists()).toBe(1);
    mockSession = { ...readySession(), isRefetching: true };
    await rerender();
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
    expect(screen.queryByLabelText('Search orders')).toBeNull();
    await act(async () => retainedRefresh());
    await act(async () => retainedSubmit());
    expect(lists()).toBe(1);
    expect(searches()).toBe(0);
    mockSession = readySession();
    await rerender();
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(lists()).toBe(2);
    expect(searches()).toBe(0);
  });

  it('reads nothing while the session record names a different user, and recovers when it matches', async () => {
    mockSession = {
      ...readySession(),
      data: { user: { id: 'coherent-user' }, session: { id: 'coherent-session', userId: 'other' } },
    };
    const { lists, rerender } = await setup(width);
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
    expect(lists()).toBe(0);
    mockSession = readySession();
    await rerender();
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(lists()).toBe(1);
  });

  it('hides retained rows the moment the session becomes incoherent', async () => {
    const { lists, rerender } = await setup(width);
    await screen.findByRole('button', LIST_ROW);
    mockSession = {
      ...readySession(),
      data: { user: { id: 'coherent-user' }, session: { id: 'coherent-session', userId: 'other' } },
    };
    await rerender();
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
    expect(screen.getByText('Loading orders…')).toBeOnTheScreen();
    expect(lists()).toBe(1);
  });

  it('never shows a list result that returned after its readiness outage', async () => {
    let finish: (response: Response) => void = () => undefined;
    let reads = 0;
    listReads = () => {
      reads += 1;
      return reads === 1
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : Response.json({ items: [listedOrder()], nextCursor: null });
    };
    const { lists, rerender } = await setup(width);
    await waitFor(() => expect(lists()).toBe(1));
    mockSession = { ...readySession(), isRefetching: true };
    await rerender();
    await act(async () =>
      finish(
        Response.json({
          items: [listedOrder('ORD-STALE1', '99999999-9999-4999-8999-999999999991')],
          nextCursor: null,
        })
      )
    );
    mockSession = readySession();
    await rerender();
    expect(screen.queryByRole('button', { name: 'Open order ORD-STALE1' })).toBeNull();
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Open order ORD-STALE1' })).toBeNull();
    expect(lists()).toBe(2);
  });
});

describe.each(WIDTHS)('landing search on %s', (_label, width) => {
  it('sends exactly one search request for one keyboard submit', async () => {
    searchRows = [listedOrder('ORD-000007', '99999999-9999-4999-8999-999999999997')];
    const { searches, lists } = await setup(width);
    const input = await screen.findByLabelText('Search orders');
    expect(input.props.returnKeyType).toBe('search');
    await fireEvent.changeText(input, 'kurta');
    expect(searches()).toBe(0);
    await fireEvent(input, 'submitEditing');
    expect(await screen.findByRole('button', { name: 'Open order ORD-000007' })).toBeOnTheScreen();
    expect(searches()).toBe(1);
    expect(lists()).toBe(1);
  });

  it('sends exactly one search request for one Find press, sharing the keyboard path', async () => {
    searchRows = [listedOrder('ORD-000007', '99999999-9999-4999-8999-999999999997')];
    const { searches } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'kurta');
    await fireEvent.press(screen.getByRole('button', { name: 'Find order' }));
    expect(await screen.findByRole('button', { name: 'Open order ORD-000007' })).toBeOnTheScreen();
    expect(searches()).toBe(1);
  });

  it('sends nothing for an invalid draft from either the keyboard or the button', async () => {
    const { searches, lists } = await setup(width);
    const input = await screen.findByLabelText('Search orders');
    await fireEvent.changeText(input, 'ab');
    await fireEvent(input, 'submitEditing');
    expect(screen.getByRole('button', { name: 'Find order' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter at least three letters or digits.');
    expect(searches()).toBe(0);
    expect(lists()).toBe(1);
  });

  it('answers an exact order number from the list read, not a second search endpoint', async () => {
    const { searches, lists } = await setup(width);
    const input = await screen.findByLabelText('Search orders');
    await fireEvent.changeText(input, 'ORD-000001');
    await fireEvent(input, 'submitEditing');
    await waitFor(() => expect(lists()).toBe(2));
    expect(searches()).toBe(0);
  });

  it('adapts the visible labels while the accessible names stay the same', async () => {
    mockPermissions = ['orders.read', 'inbox.read'];
    await setup(width);
    await screen.findByLabelText('Search orders');
    const desktop = width >= 1024;
    expect(
      screen.getByPlaceholderText(desktop ? 'Order, product, SKU, name or phone' : 'Search orders')
    ).toBeOnTheScreen();
    expect(screen.getByText(desktop ? 'Find order' : 'Find')).toBeOnTheScreen();
    expect(screen.getByText(desktop ? 'Clear search' : 'Clear')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Find order' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeOnTheScreen();
  });

  it('keeps the customer-free placeholder on desktop without inbox access', async () => {
    mockPermissions = [...PERMISSIONS].filter((permission) => permission === 'orders.read');
    await setup(width);
    await screen.findByLabelText('Search orders');
    if (width >= 1024)
      expect(screen.getByPlaceholderText('Order, product or SKU')).toBeOnTheScreen();
    else expect(screen.getByPlaceholderText('Search orders')).toBeOnTheScreen();
  });
});
