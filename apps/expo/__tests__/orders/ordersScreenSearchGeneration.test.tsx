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
// The latest press handler the app handed to each button, so a test can call one after it was retired.
const mockPresses = new Map<string, () => void>();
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
const NUL = 'bra\u0000vo';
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
  /** Search terms sent so far, in order. */
  const sent = () =>
    transport.calls
      .filter((call) => call.method === 'POST' && call.path.endsWith('/orders/search'))
      .map((call) => (JSON.parse(call.body ?? '{}') as { search: string }).search);
  return { ...transport, sent, lists: () => transport.count('GET', '/orders') };
}

/** The search field's labelled name for the current width. */
const FIND = (width: number) => (width >= 1024 ? 'Find order' : 'Find');
const CLEAR = (width: number) => (width >= 1024 ? 'Clear search' : 'Clear');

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

/** The labelled search input. */
const input = () => screen.getByLabelText('Search orders');

beforeEach(() => {
  mockPresses.clear();
  listReads = undefined;
  mockSession = {
    data: { user: { id: 'gen-user' }, session: { id: 'gen-session', userId: 'gen-user' } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
});

describe.each(WIDTHS)('landing search generations on %s', (_label, width) => {
  it('sends nothing for a retained Enter of draft A after a newer B, then sends B once from the current handler', async () => {
    const { sent } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const retainedEnter = findHandler('onSubmitEditing');
    await fireEvent.changeText(input(), 'bravo');
    await act(async () => retainedEnter());
    expect(sent()).toEqual([]);
    expect(input().props.value).toBe('bravo');
    await fireEvent(input(), 'submitEditing');
    await waitFor(() => expect(sent()).toEqual(['bravo']));
  });

  it('sends nothing for a retained Find of A after a control-character draft, and recovers with a new valid draft', async () => {
    const { sent } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const retainedFind = mockPresses.get(FIND(width));
    await fireEvent.changeText(input(), NUL);
    await act(async () => retainedFind?.());
    await fireEvent(input(), 'submitEditing');
    expect(sent()).toEqual([]);
    await fireEvent.changeText(input(), 'charlie');
    await fireEvent(input(), 'submitEditing');
    await waitFor(() => expect(sent()).toEqual(['charlie']));
  });

  it('sends nothing when the newer draft lands in the same tick as the retained submit', async () => {
    const { sent } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const retainedEnter = findHandler('onSubmitEditing');
    const type = findHandler('onChangeText');
    await act(async () => {
      type('bravo');
      retainedEnter();
    });
    expect(sent()).toEqual([]);
    await fireEvent(input(), 'submitEditing');
    await waitFor(() => expect(sent()).toEqual(['bravo']));
  });

  it('sends one request when Enter and Find both fire before the next render', async () => {
    const { sent } = await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const enter = findHandler('onSubmitEditing');
    const find = mockPresses.get(FIND(width));
    await act(async () => {
      enter();
      find?.();
    });
    await waitFor(() => expect(sent()).toEqual(['alpha']));
  });

  it('keeps a newer draft when a clear retained from an earlier render fires, in a later or the same tick', async () => {
    await setup(width);
    await fireEvent.changeText(await screen.findByLabelText('Search orders'), 'alpha');
    const retainedClear = mockPresses.get(CLEAR(width));
    await fireEvent.changeText(input(), 'bravo');
    await act(async () => retainedClear?.());
    expect(input().props.value).toBe('bravo');
    const currentClear = mockPresses.get(CLEAR(width));
    const type = findHandler('onChangeText');
    await act(async () => {
      type('charlie');
      currentClear?.();
    });
    expect(input().props.value).toBe('charlie');
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
    expect(input().props.value).toBe('');
  });

  it('keeps the field mounted while typing, so focus and the list are untouched', async () => {
    const { lists } = await setup(width);
    const first = await screen.findByLabelText('Search orders');
    await fireEvent.changeText(first, 'alpha');
    await fireEvent.changeText(first, 'bravo');
    expect(screen.getByLabelText('Search orders')).toBe(first);
    expect(screen.getByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(lists()).toBe(1);
  });
});

describe.each(WIDTHS)('landing filter generation on %s', (_label, width) => {
  it('ignores a refresh retained from an earlier filter and reads once for the new filter', async () => {
    const { lists } = await setup(width);
    await screen.findByRole('button', LIST_ROW);
    const retainedRefresh = findHandler('onRefresh');
    await fireEvent.press(screen.getByRole('button', { name: 'New' }));
    await waitFor(() => expect(lists()).toBe(2));
    await act(async () => retainedRefresh());
    expect(lists()).toBe(2);
    await screen.findByRole('button', LIST_ROW);
    await act(async () => findHandler('onRefresh')());
    await waitFor(() => expect(lists()).toBe(3));
  });

  it('never shows a result that returns for an earlier filter', async () => {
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
    const { lists } = await setup(width);
    await waitFor(() => expect(lists()).toBe(1));
    await fireEvent.press(screen.getByRole('button', { name: 'New' }));
    await act(async () =>
      finish(
        Response.json({
          items: [listedOrder('ORD-OLDFLT', '99999999-9999-4999-8999-999999999991')],
          nextCursor: null,
        })
      )
    );
    expect(await screen.findByRole('button', LIST_ROW)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Open order ORD-OLDFLT' })).toBeNull();
  });

  it('still latches a real refusal that returns for an earlier filter in the same visit', async () => {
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
    const { lists } = await setup(width);
    await waitFor(() => expect(lists()).toBe(1));
    await fireEvent.press(screen.getByRole('button', { name: 'New' }));
    await screen.findByRole('button', LIST_ROW);
    await act(async () =>
      finish(Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 }))
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Order access changed. Reopen the workspace and try again.'
    );
    expect(screen.queryByRole('button', LIST_ROW)).toBeNull();
  });
});
