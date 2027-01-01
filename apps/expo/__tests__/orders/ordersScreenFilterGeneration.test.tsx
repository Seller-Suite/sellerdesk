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
const mockAuthority = createOrderDirectoryAuthorityFixture(
  () => mockSession,
  () => ({ id: WORKSPACE_ID, permissions: ['orders.read'] }),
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
const WIDTHS = [
  ['desktop', 1280],
  ['narrow', 390],
] as const;
let listReads: (() => Response | Promise<Response>) | undefined;

/** Mount the actual Orders route over the synthetic transport at the given window width. */
async function setup(width: number) {
  Dimensions.set(buildWindow(width));
  const transport = createTransport({
    capability: () => capabilityFor({ permissions: ['orders.read'] }),
    list: () => listReads?.() ?? [listedOrder()],
    create: async () => Response.json({}, { status: 500 }),
    search: () => [listedOrder('ORD-000007', '99999999-9999-4999-8999-999999999997')],
  });
  const harness = createWrapper(transport.fetchMock);
  await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(harness.Wrapper) });
  return {
    ...transport,
    lists: () => transport.count('GET', '/orders'),
    searches: () => transport.count('POST', '/orders/search'),
  };
}

/** The press handler a rendered button exposes right now; a Pressable reads its latest props, so this is only for same-tick use. */
function retainPress(name: string): () => void {
  const { onClick } = screen.getByRole('button', { name }).props as {
    onClick?: (event: unknown) => void;
  };
  if (!onClick) throw new Error(`Expected ${name} to expose a press handler.`);
  return () => onClick({ stopPropagation: () => undefined, nativeEvent: {} });
}

/** A handler the rendered tree handed to the host, found by prop name. */
function findHandler(prop: string): (...args: unknown[]) => void {
  let handler: ((...args: unknown[]) => void) | undefined;
  /** Walk the rendered tree for the first node that carries the handler. */
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    const { props, children } = node as { props?: Record<string, unknown>; children?: unknown[] };
    const candidate = props?.[prop];
    if (!handler && typeof candidate === 'function')
      handler = candidate as (...args: unknown[]) => void;
    children?.forEach(visit);
  }
  const json = screen.toJSON();
  (Array.isArray(json) ? json : [json]).forEach(visit);
  if (!handler) throw new Error(`Expected the landing to expose ${prop}.`);
  return handler;
}

/** Applies a status filter through its visible toggle and waits for that filter's list. */
async function applyStatus(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
  await screen.findByRole('button', LIST_ROW);
}

beforeEach(() => {
  listReads = undefined;
  mockSession = {
    data: { user: { id: 'fg-user' }, session: { id: 'fg-session', userId: 'fg-user' } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
});

describe.each(WIDTHS)('landing monotonic filter generation on %s', (_label, width) => {
  it('lets no callback of the first All filter act after the filter went All, New, All again', async () => {
    const { lists, searches } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    await screen.findByRole('button', LIST_ROW);
    const retainedRefresh = findHandler('onRefresh');
    const retainedEnter = findHandler('onSubmitEditing');
    await applyStatus('New');
    await applyStatus('All');
    expect(lists()).toBe(3);
    await act(async () => {
      retainedRefresh();
      retainedEnter();
    });
    expect(lists()).toBe(3);
    expect(searches()).toBe(0);
    expect(screen.getByRole('button', { name: 'All', selected: true })).toBeOnTheScreen();
    await screen.findByRole('button', LIST_ROW);
    await act(async () => findHandler('onRefresh')());
    await waitFor(() => expect(lists()).toBe(4));
  });

  it('retires an old filter toggle fired in the same tick as a newer filter, with one read', async () => {
    const { lists } = await setup(width);
    await screen.findByRole('button', LIST_ROW);
    const newToggle = retainPress('New');
    const shippedToggle = retainPress('Shipped');
    await act(async () => {
      newToggle();
      shippedToggle();
    });
    await screen.findByRole('button', LIST_ROW);
    expect(screen.getByRole('button', { name: 'New', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Shipped', selected: false })).toBeOnTheScreen();
    expect(lists()).toBe(2);
  });

  it('retires a search applied from an earlier filter generation without a request', async () => {
    const { searches, lists } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const retainedEnter = findHandler('onSubmitEditing');
    const retainedFind = findHandler('onSubmitEditing');
    await applyStatus('New');
    await act(async () => {
      retainedEnter();
      retainedFind();
    });
    expect(searches()).toBe(0);
    expect(lists()).toBe(2);
    await fireEvent(screen.getByLabelText('Search orders'), 'submitEditing');
    await waitFor(() => expect(searches()).toBe(1));
  });

  it('does not open a row retained from the first All filter after ABA', async () => {
    await setup(width);
    const row = (await screen.findByRole('button', LIST_ROW)).props as {
      onClick?: (event: unknown) => void;
    };
    const retainedOpen = () => row.onClick?.({ stopPropagation: () => undefined, nativeEvent: {} });
    await applyStatus('New');
    await applyStatus('All');
    await act(async () => retainedOpen());
    expect(screen.queryByTestId('order-detail-screen')).toBeNull();
    expect(screen.getByRole('button', LIST_ROW)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', LIST_ROW));
    expect(await screen.findByTestId('order-detail-screen')).toBeOnTheScreen();
  });

  it('sends nothing for a retry bound to a filter that returned, then reads for the current filter', async () => {
    let reads = 0;
    let fail: (response: Response) => void = () => undefined;
    listReads = () => {
      reads += 1;
      return reads === 1
        ? new Promise<Response>((resolve) => {
            fail = resolve;
          })
        : Response.json({ items: [listedOrder()], nextCursor: null });
    };
    const { lists } = await setup(width);
    await waitFor(() => expect(lists()).toBe(1));
    await fireEvent.press(screen.getByRole('button', { name: 'New' }));
    await screen.findByRole('button', LIST_ROW);
    await fireEvent.press(screen.getByRole('button', { name: 'All' }));
    await screen.findByRole('button', LIST_ROW);
    const before = lists();
    await act(async () =>
      fail(Response.json({ error: { code: 'internal', message: 'x' } }, { status: 500 }))
    );
    expect(lists()).toBe(before);
    expect(screen.getByRole('button', LIST_ROW)).toBeOnTheScreen();
  });

  it('still latches a real refusal from the first filter after ABA in the same visit', async () => {
    let reads = 0;
    let finish: (response: Response) => void = () => undefined;
    listReads = () => {
      reads += 1;
      return reads === 1
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : Response.json({ items: [listedOrder()], nextCursor: null });
    };
    const { lists } = await setup(width);
    await waitFor(() => expect(lists()).toBe(1));
    await applyStatus('New');
    await applyStatus('All');
    await act(async () =>
      finish(Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 }))
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Order access changed. Reopen the workspace and try again.'
    );
  });
});
