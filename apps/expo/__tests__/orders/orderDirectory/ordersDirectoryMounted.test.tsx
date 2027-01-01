// Paired acceptance: run only with the new presentation mounted on the actual Orders route.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions, Platform } from 'react-native';
import type { PropsWithChildren } from 'react';

import OrdersRoute from '@/app/(workspace)/orders';

import {
  capabilityFor,
  getActiveClient,
  createTransport,
  createdOrderBody,
  createWrapper,
  listedOrder,
  LISTED_ORDER_ID,
  WORKSPACE_ID,
  type RouteState,
} from '../../utils/ordersRouteHarness';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { routeConnection } from '../../utils/connectionFixture';
import { blurRoute, focusRoute, resetRouterMock } from '../../utils/customerRouterMock';

const permissions = ['orders.read'] as const;
const originalPlatform = Platform.OS;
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
const mockRoot = createRootSessionProofFixture(() => mockSession);
const mockAtom = createMirroredSessionAtom(() => mockSession);
const mockSelection = createWorkspaceSelectionProof();
const mockRetained = new Map<string, () => void>();
jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
// The RN test renderer has no DOM. Inject the exact generation source exposed by the
// root native proof context; all admission logic, membership, root and selection are real.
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
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  return {
    ...actual,
    Pressable: (props: React.ComponentProps<typeof actual.Pressable>) => {
      if (props.accessibilityLabel?.startsWith('Open order ') && props.onPress)
        mockRetained.set(props.accessibilityLabel, () => props.onPress?.({} as never));
      return <actual.Pressable {...props} />;
    },
  };
});

jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: {
      id: '11111111-1111-4111-8111-111111111111',
      permissions,
    },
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

const originalDimensions = {
  window: Dimensions.get('window'),
  screen: Dimensions.get('screen'),
};
beforeEach(() => {
  Platform.OS = 'ios';
  mockSession = readySession();
  mockRoot.notify();
  mockAtom.notify();
  routeConnection.setLive(true);
  resetRouterMock();
});
afterEach(async () => {
  await act(async () => cleanup());
  Dimensions.set(originalDimensions);
  Platform.OS = originalPlatform;
  mockRetained.clear();
  mockSelection.retire();
});

describe.each([
  ['wide', 1440],
  ['mobile', 393],
] as const)('actual Orders directory at %s width', (layout, width) => {
  const order = listedOrder();

  async function mount(
    list: () => ReturnType<typeof listedOrder>[] | Response | Promise<Response>,
    capability: RouteState['capability'] = () => capabilityFor({ permissions: [...permissions] })
  ) {
    Dimensions.set(buildWindow(width));
    const transport = createTransport({
      capability,
      list,
      create: async () => Response.json({}, { status: 500 }),
      detail: () => ({
        order: {
          ...createdOrderBody(order.customerId, order.orderNumber).order,
          id: order.id,
          payment: order.payment,
        },
      }),
    });
    const harness = createWrapper(transport.fetchMock);
    mockSelection.commit(WORKSPACE_ID, permissions.join(','), {
      userId: mockSession.data.user.id,
      sessionId: mockSession.data.session.id,
      client: getActiveClient()!,
    });
    function Wrapper({ children }: PropsWithChildren) {
      return (
        <harness.Wrapper>
          <mockRoot.Wrapper>{children}</mockRoot.Wrapper>
        </harness.Wrapper>
      );
    }
    await render(<OrdersRoute />, { wrapper: Wrapper });
    return transport;
  }

  it('shows the current read in its respective layout and opens only the matching detail', async () => {
    const transport = await mount(() => [order]);
    const open = await screen.findByRole('button', { name: 'Open order ORD-000001' });
    const wide = layout === 'wide';
    expect(screen.queryByTestId('orderDirectoryTableHeader') !== null).toBe(wide);
    expect(screen.queryByTestId(`orderDirectoryTableRow-${LISTED_ORDER_ID}`) !== null).toBe(wide);
    expect(screen.queryByTestId(`orderDirectoryCard-${LISTED_ORDER_ID}`) !== null).toBe(!wide);
    expect(screen.getByLabelText('Payment: Unpaid')).toBeOnTheScreen();
    expect(screen.getByText('₹9.00')).toBeOnTheScreen();
    expect(screen.queryByText(order.customerId)).toBeNull();
    expect(transport.count('GET', '/orders')).toBe(1);
    await fireEvent.press(open);
    await waitFor(() => {
      expect(
        transport.calls.some(
          (call) =>
            call.method === 'GET' &&
            call.path === `/api/workspaces/${WORKSPACE_ID}/orders/${LISTED_ORDER_ID}`
        )
      ).toBe(true);
    });
    expect(await screen.findByText('TEST-ONLY item')).toBeOnTheScreen();
    expect(transport.calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('does not show a table, private row or invented empty-state count after permission refusal', async () => {
    const transport = await mount(() => Response.json({}, { status: 403 }));
    expect(
      await screen.findByText('Order access changed. Reopen the workspace and try again.')
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('orderDirectoryTableHeader')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open order ORD-000001' })).toBeNull();
    expect(screen.queryByText('No orders yet')).toBeNull();
    expect(transport.calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('renders the existing truthful empty state without a table header', async () => {
    const transport = await mount(() => []);
    expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
    expect(screen.queryByTestId('orderDirectoryTableHeader')).toBeNull();
    expect(transport.calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('retires a captured row on actual root SDK same-tick ABA before React commits and reads again', async () => {
    const transport = await mount(() => [order]);
    await screen.findByRole('button', { name: 'Open order ORD-000001' });
    const stale = mockRetained.get('Open order ORD-000001')!;
    await act(async () => {
      mockSession = { ...mockSession, isRefetching: true };
      mockRoot.notify();
      mockAtom.notify();
      mockSession = readySession();
      mockRoot.notify();
      mockAtom.notify();
      stale();
    });
    expect(transport.count('GET', '/' + LISTED_ORDER_ID)).toBe(0);
    await waitFor(() => expect(transport.count('GET', '/orders')).toBe(2));
    await screen.findByRole('button', { name: 'Open order ORD-000001' });
    await act(async () => stale());
    expect(transport.count('GET', '/' + LISTED_ORDER_ID)).toBe(0);
  });

  it('rejects a late page after a same-tick selection ABA rather than showing stale rows', async () => {
    let resolve!: (value: Response) => void;
    const delayed = new Promise<Response>((done) => {
      resolve = done;
    });
    let reads = 0;
    const transport = await mount(() => (++reads === 1 ? delayed : []));
    await waitFor(() => expect(transport.count('GET', '/orders')).toBe(1));
    await act(async () => {
      mockSelection.retire();
      mockSelection.commit(WORKSPACE_ID, permissions.join(','), {
        userId: mockSession.data.user.id,
        sessionId: mockSession.data.session.id,
        client: getActiveClient()!,
      });
      resolve(Response.json({ items: [order], nextCursor: null }));
    });
    expect(await screen.findByText('No orders yet')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Open order ORD-000001' })).toBeNull();
  });

  it('retains no row authority through focus and connection ABA', async () => {
    const transport = await mount(() => [order]);
    await screen.findByRole('button', { name: 'Open order ORD-000001' });
    const old = mockRetained.get('Open order ORD-000001')!;
    await act(async () => {
      blurRoute();
      focusRoute();
      old();
    });
    expect(transport.count('GET', '/' + LISTED_ORDER_ID)).toBe(0);
    await screen.findByRole('button', { name: 'Open order ORD-000001' });
    const latest = mockRetained.get('Open order ORD-000001')!;
    await act(async () => {
      routeConnection.flap();
      latest();
    });
    expect(transport.count('GET', '/' + LISTED_ORDER_ID)).toBe(0);
    await screen.findByRole('button', { name: 'Open order ORD-000001' });
    expect(transport.calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('does not fetch any orders when the canonical member read refuses access', async () => {
    const transport = await mount(
      () => [order],
      () => Response.json({}, { status: 403 })
    );
    expect(
      await screen.findByText('Order access changed. Reopen the workspace and try again.')
    ).toBeOnTheScreen();
    expect(transport.count('GET', '/orders')).toBe(0);
    expect(screen.queryByRole('button', { name: 'Open order ORD-000001' })).toBeNull();
  });

  it('does not mistake a conflicting member permission fingerprint for an empty list', async () => {
    const transport = await mount(
      () => [order],
      () => capabilityFor({ permissions: [] })
    );
    expect(await screen.findByText('Could not verify order access.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(transport.count('GET', '/orders')).toBe(0);
  });
});
