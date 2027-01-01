import { createApiClient, createOrder } from '@repo/api-client';
import { render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

import OrdersRoute from '@/app/(workspace)/orders';
import { MANUAL_ORDER_CREATE_MOUNT_ENABLED } from '@/orders/createOrderEntry/constants';

import {
  CUSTOMER_ID,
  WORKSPACE_ID,
  getActiveClient,
  PERMISSIONS,
  VARIANT_ID,
  capabilityFor,
  createTransport,
  createWrapper,
  listedOrder,
} from '../../utils/ordersRouteHarness';
import { createOrderDirectoryAuthorityFixture } from '../../utils/orderDirectoryAuthorityFixture';
import { buildWindow } from '../../utils/quickEditFixtures';

const mockSession = () => ({
  data: {
    user: { id: 'hard-off-user' },
    session: { id: 'hard-off-session', userId: 'hard-off-user' },
  },
  isPending: false,
  isRefetching: false,
  error: null,
});
const mockAuthority = createOrderDirectoryAuthorityFixture(
  mockSession,
  () => ({ id: WORKSPACE_ID, permissions: PERMISSIONS }),
  getActiveClient
);
jest.mock(
  'expo-router',
  () => jest.requireActual('../../utils/customerRouterMock').expoRouterModule
);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));

// This suite deliberately does NOT mock the mount constant: it proves what actually ships.
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: {
      id: '11111111-1111-4111-8111-111111111111',
      permissions: ['orders.read', 'orders.create', 'inbox.read', 'products.read'],
    },
    isSelectionReady: true,
    selectionProof: mockAuthority.selection,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession(),
    $store: {
      atoms: {
        get session() {
          return mockAuthority.atom;
        },
      },
    },
  },
}));

const WIDTHS = [
  ['desktop', 1280],
  ['narrow', 390],
] as const;

it('ships with the manual order mount hard-false', () => {
  expect(MANUAL_ORDER_CREATE_MOUNT_ENABLED).toBe(false);
});

describe.each(WIDTHS)('actual Orders route on %s', (_label, width) => {
  it('offers no manual order entry and sends nothing even when the server reports every gate on', async () => {
    Dimensions.set(buildWindow(width));
    const transport = createTransport({
      capability: () => capabilityFor({ canCreateOrder: true, permissions: PERMISSIONS }),
      list: () => [listedOrder()],
      create: async () => Response.json({}, { status: 201 }),
    });
    const { Wrapper } = createWrapper(transport.fetchMock);
    await render(<OrdersRoute />, { wrapper: mockAuthority.wrap(Wrapper) });
    expect(await screen.findByRole('button', { name: 'Open order ORD-000001' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Create order' })).toBeNull();
    expect(screen.queryByTestId('manual-order-draft')).toBeNull();
    expect(screen.queryByTestId('customer-picker-input')).toBeNull();
    // The directory performs one read-only authoritative membership check; no write capability is used.
    expect(transport.count('GET', '/write-capabilities')).toBe(1);
    expect(transport.count('POST', '/orders')).toBe(0);
    expect(transport.count('POST', '/order-customers/search')).toBe(0);
    await waitFor(() => expect(transport.count('GET', '/orders')).toBe(1));
  });
});

describe('typed client against a closed manual create endpoint', () => {
  it('surfaces a 503 service_unavailable as an ApiError (server behaviour is covered in apps/api orders routes tests)', async () => {
    const transport = createTransport({
      capability: () => capabilityFor({ canCreateOrder: false }),
      list: () => [listedOrder()],
      create: async () =>
        Response.json(
          {
            error: {
              code: 'service_unavailable',
              message: 'Creating orders is not available yet.',
            },
          },
          { status: 503 }
        ),
    });
    const client = createApiClient('http://api.test', { fetch: transport.fetchMock });
    await expect(
      createOrder(
        client,
        '11111111-1111-4111-8111-111111111111',
        {
          customerId: CUSTOMER_ID,
          lines: [{ variantId: VARIANT_ID, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
          fulfilmentMethod: 'pickup',
        },
        { idempotencyKey: 'TEST-ONLY-hard-off-key-0001' }
      )
    ).rejects.toMatchObject({ status: 503, code: 'service_unavailable' });
    expect(transport.count('POST', '/orders')).toBe(1);
  });
});
