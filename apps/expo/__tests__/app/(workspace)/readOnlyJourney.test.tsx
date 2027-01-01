// App-route acceptance for the supported read-only seller journey: Orders → order detail (fulfilment, payment history)
// → Products → Inventory and stock history, plus workspace switching and server refusals. It mounts the actual route
// entrypoints inside the real workspace provider and talks to a typed synthetic transport (the real Hono RPC client over a
// fake fetch). Only the Better Auth session and Expo Router navigator are stood in for; no network, provider or live data.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  catalogProductsPageSchema,
  catalogVariantsPageSchema,
  compatibleOrderDetailResponseSchema,
  listOrdersResponseSchema,
  paymentHistoryResponseSchema,
  stockHistoryResponseSchema,
  WorkspaceRole,
  type Permission,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useState, type ComponentType, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Pressable, Text } from 'react-native';

import InventoryRoute from '@/app/(workspace)/inventory';
import OrdersRoute from '@/app/(workspace)/orders';
import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import ProductsRoute from '@/app/(workspace)/products';
import { catalogFixtureNavigation as mockFixtureNavigation } from '../../utils/catalogReadAuthorityFixture';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { buildWindow } from '../../utils/quickEditFixtures';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';

const mockCanGoBack = jest.fn<boolean, []>();
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockOrderIdParam = '';
const mockUserId = 'TEST-ONLY user';
let mockSessionId: string | undefined = 'TEST-ONLY session';
const mockSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: { id: mockUserId },
    session: mockSessionId ? { id: mockSessionId, userId: mockUserId } : undefined,
  },
});
const mockRoot = createRootSessionProofFixture(mockSession);
const mockAtom = createMirroredSessionAtom(mockSession);
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../../utils/connectionFixture').routeConnection.proof,
}));

// Only the Expo Router navigator calls the order detail route makes are stood in for; the screens under test are real.
jest.mock('expo-router', () => ({
  useNavigation: () => mockFixtureNavigation,
  ...jest.requireActual('../../utils/customerRouterMock').expoRouterModule,
  router: {
    canGoBack: () => mockCanGoBack(),
    back: () => mockBack(),
    replace: (href: string) => mockReplace(href),
  },
  useLocalSearchParams: () => ({ orderId: mockOrderIdParam }),
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession(),
    $store: {
      atoms: {
        get session() {
          return mockAtom.atom;
        },
      },
    },
  },
}));

/** Builds a valid v4 UUID from a small number so fixtures stay readable and contract-valid. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ACME = uuid(1);
const GLOBEX = uuid(2);
const ORDER_ACME = uuid(11);
const ORDER_GLOBEX = uuid(12);
const PRODUCT_ACME = uuid(21);
const VARIANT_ACME = uuid(31);
const MEMBER = uuid(41);
const PAYMENT_ONE = uuid(51);
const PAYMENT_TWO = uuid(52);
const REFUND = uuid(53);
const MOVEMENT_ONE = uuid(61);
const MOVEMENT_TWO = uuid(62);

const READ_ONLY_PERMISSIONS: Permission[] = ['orders.read', 'products.read'];
const ORDERS_ONLY_PERMISSIONS: Permission[] = ['orders.read'];
const WORKSPACES: readonly WorkspaceListItem[] = [
  {
    id: ACME,
    name: 'Acme',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.AGENT,
    permissions: READ_ONLY_PERMISSIONS,
  },
  {
    id: GLOBEX,
    name: 'Globex',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.AGENT,
    permissions: ORDERS_ONLY_PERMISSIONS,
  },
];

const acmeDetail = {
  id: ORDER_ACME,
  version: 3,
  orderNumber: 'ORD-000101',
  customerId: uuid(71),
  conversationId: null,
  currency: 'INR',
  status: 'shipped',
  paymentStatus: 'partially_paid',
  fulfilmentStatus: 'shipped',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [
    {
      lineId: uuid(81),
      variantId: VARIANT_ACME,
      productName: 'TEST-ONLY Linen shirt',
      variantLabel: 'Blue / M',
      sku: 'LIN-BLU-M',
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
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550101',
    line1: 'TEST-ONLY 1 Example Road',
    city: 'TEST City',
    state: 'TS',
    postalCode: '00000',
    country: 'US',
  },
  notes: null,
  createdAt: '2026-12-28T09:00:00.000Z',
  updatedAt: '2026-12-29T09:00:00.000Z',
  payment: { paidMinor: 20000, refundedMinor: 5000, netPaidMinor: 15000, remainingMinor: 9000 },
};
const globexDetail = {
  ...acmeDetail,
  id: ORDER_GLOBEX,
  orderNumber: 'ORD-000202',
  customerId: uuid(72),
  status: 'processing',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'packed',
  fulfilmentMethod: 'pickup',
  items: [
    {
      ...acmeDetail.items[0]!,
      lineId: uuid(82),
      variantId: uuid(32),
      productName: 'TEST-ONLY Globex mug',
      variantLabel: null,
      sku: null,
      quantity: 1,
      unitPriceMinor: 5000,
      grossMinor: 5000,
      netMinor: 5000,
      totalMinor: 5000,
    },
  ],
  totals: { ...acmeDetail.totals, subtotalMinor: 5000, totalMinor: 5000 },
  shippingAddress: null,
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 5000 },
};

/** The list row an order detail corresponds to; the list never carries lines, address or notes. */
function toListRow(detail: typeof acmeDetail | typeof globexDetail) {
  const { id, orderNumber, customerId, conversationId, currency, status, payment } = detail;
  return {
    id,
    orderNumber,
    customerId,
    conversationId,
    currency,
    status,
    paymentStatus: detail.paymentStatus,
    fulfilmentStatus: detail.fulfilmentStatus,
    returnStatus: detail.returnStatus,
    lineCount: 1,
    unitCount: detail.items[0]!.quantity,
    totalMinor: detail.totals.totalMinor,
    payment,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

const paymentPages = {
  first: {
    items: [
      {
        id: PAYMENT_ONE,
        kind: 'payment',
        amountMinor: 15000,
        method: 'upi',
        recordedByMemberId: MEMBER,
        recordedAt: '2026-12-28T10:00:00.000Z',
      },
      {
        id: PAYMENT_TWO,
        kind: 'payment',
        amountMinor: 5000,
        method: 'cod',
        recordedByMemberId: MEMBER,
        recordedAt: '2026-12-28T11:00:00.000Z',
      },
    ],
    nextCursor: PAYMENT_TWO,
  },
  second: {
    items: [
      {
        id: REFUND,
        kind: 'refund',
        amountMinor: 5000,
        method: 'cash',
        recordedByMemberId: MEMBER,
        recordedAt: '2026-12-29T08:00:00.000Z',
      },
    ],
    nextCursor: null,
  },
};
const catalogProducts = {
  items: [
    {
      id: PRODUCT_ACME,
      name: 'TEST-ONLY Linen shirt',
      description: 'TEST-ONLY description',
      category: 'TEST-ONLY Apparel',
      version: 1,
    },
  ],
  cursor: null,
};
const catalogVariants = {
  items: [
    {
      id: VARIANT_ACME,
      productId: PRODUCT_ACME,
      productName: 'TEST-ONLY Linen shirt',
      sku: 'LIN-BLU-M',
      label: 'Blue / M',
      currency: 'INR',
      salePriceMinor: 12000,
      taxBasisPoints: 0,
      onHand: 9,
      reserved: 4,
      available: 5,
      version: 1,
    },
  ],
  cursor: null,
};
const stockRow = {
  id: MOVEMENT_ONE,
  kind: 'deduct',
  source: 'order',
  occurredAt: '2026-12-30T10:00:00.000Z',
  variant: {
    id: VARIANT_ACME,
    productId: PRODUCT_ACME,
    productName: 'TEST-ONLY Linen shirt',
    variantLabel: 'Blue / M',
    sku: 'LIN-BLU-M',
  },
  onHandDelta: -2,
  reservedDelta: -2,
  availableDelta: 0,
  availableBefore: null,
  availableAfter: null,
  order: { id: ORDER_ACME, orderNumber: 'ORD-000101' },
  actor: { memberId: MEMBER, displayName: 'TEST-ONLY actor' },
  note: null,
};
const stockHistory = {
  items: [
    stockRow,
    {
      ...stockRow,
      id: MOVEMENT_TWO,
      kind: 'adjustment',
      source: 'manual_adjustment',
      onHandDelta: 3,
      reservedDelta: 0,
      availableDelta: 3,
      order: null,
      note: 'TEST-ONLY recount',
    },
  ],
  access: { order: true, actor: true, note: true },
  nextCursor: null,
};

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const unexpectedRequests: string[] = [];
let refusal: (workspaceId: string, route: string) => number | undefined;
let queryClient: QueryClient;
let transport: ReturnType<typeof createApiClient>;

/** Answers one synthetic request, validating each fixture with the contract the real client parses it with. */
function serve(url: URL): Response {
  const [, api, workspaces, workspaceId = '', ...rest] = url.pathname.split('/');
  const route = rest.join('/');
  const status = refusal(workspaceId, route);
  if (status) {
    return Response.json(
      { error: { code: 'forbidden', message: 'TEST-ONLY refusal' } },
      { status }
    );
  }
  const isAcme = workspaceId === ACME;
  const isGlobex = workspaceId === GLOBEX;
  if (api === 'api' && workspaces === 'workspaces' && (isAcme || isGlobex)) {
    if (route === 'write-capabilities') {
      return Response.json({
        workspaceId,
        memberId: MEMBER,
        currency: 'INR',
        permissions: WORKSPACES.find((item) => item.id === workspaceId)?.permissions ?? [],
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    }
    if (route === 'orders') {
      const row = toListRow(isAcme ? acmeDetail : globexDetail);
      return Response.json(listOrdersResponseSchema.parse({ items: [row], nextCursor: null }));
    }
    const detail = isAcme ? acmeDetail : globexDetail;
    if (route === `orders/${detail.id}`) {
      return Response.json(compatibleOrderDetailResponseSchema.parse({ order: detail }));
    }
    if (route === `orders/${detail.id}/payment-history`) {
      const page = isAcme
        ? url.searchParams.get('cursor') === PAYMENT_TWO
          ? paymentPages.second
          : paymentPages.first
        : { items: [], nextCursor: null };
      return Response.json(paymentHistoryResponseSchema.parse(page));
    }
    if (isAcme && route === 'products') {
      return Response.json(catalogProductsPageSchema.parse(catalogProducts));
    }
    if (isAcme && route === 'products/variants') {
      return Response.json(catalogVariantsPageSchema.parse(catalogVariants));
    }
    if (isAcme && route === 'inventory/stock-movements') {
      return Response.json(stockHistoryResponseSchema.parse(stockHistory));
    }
  }
  unexpectedRequests.push(`${api}/${workspaces}/${workspaceId}/${route}`);
  return Response.json({ error: { code: 'not_found', message: 'Unexpected' } }, { status: 404 });
}

const THEME_STORAGE = { read: () => 'light' as const, write: jest.fn() };
let storage: ReturnType<typeof createMemoryStorage>['storage'];

/** The real workspace provider, query client and typed transport that the app stack gives every workspace route. */
function SessionWrapper({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={THEME_STORAGE}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={transport}>
          <mockRoot.Wrapper>
            <WorkspaceSelectionHostProvider sessionId={mockSessionId} client={transport}>
              <WorkspaceProvider storage={storage} userId={mockUserId} workspaces={WORKSPACES}>
                {children}
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </mockRoot.Wrapper>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

const ROUTES: Record<string, ComponentType> = {
  orders: OrdersRoute,
  products: ProductsRoute,
  inventory: InventoryRoute,
};

/** Stands in for the Expo Router navigator and the shell's business switcher: it only picks which real route screen is mounted and which workspace is selected. */
function JourneyHost() {
  const [routeName, setRouteName] = useState('orders');
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  const Route = ROUTES[routeName]!;
  return (
    <>
      {Object.keys(ROUTES).map((name) => (
        <Pressable
          accessibilityLabel={`Test host: go to ${name}`}
          accessibilityRole="button"
          key={name}
          onPress={() => setRouteName(name)}
        >
          <Text>{name}</Text>
        </Pressable>
      ))}
      {workspaces.map((workspace) => (
        <Pressable
          accessibilityLabel={`Test host: switch to ${workspace.name}`}
          accessibilityRole="button"
          key={workspace.id}
          onPress={() => selectWorkspace(workspace.id)}
        >
          <Text>{workspace.name}</Text>
        </Pressable>
      ))}
      <Route />
    </>
  );
}

// Every request the typed client sent, with its parsed URL and method.
const requests = () =>
  fetchMock.mock.calls.map(([input, init]) => ({
    url: new URL(String(input)),
    method: init?.method ?? 'GET',
  }));
// The requests sent to one workspace route, such as `orders` or `products/variants`.
const requestsTo = (workspaceId: string, route: string) =>
  requests().filter(({ url }) => url.pathname === `/api/workspaces/${workspaceId}/${route}`);
// The query keys still cached that mention a workspace id, to prove a switch left none behind.
const cachedKeysMentioning = (workspaceId: string) =>
  queryClient
    .getQueryCache()
    .findAll()
    .map((query) => JSON.stringify(query.queryKey))
    .filter((key) => key.includes(workspaceId));
// The order detail sections in the order the layout renders them, which differs between wide and narrow.
const sectionOrder = () =>
  screen
    .getAllByTestId(/^order-(actions|totals|payment|return|items|customer|state-summary)$/)
    .map((node) => String(node.props.testID));

const appStateBefore = AppState.currentState;
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  AppState.currentState = 'active';
  jest.clearAllMocks();
  unexpectedRequests.length = 0;
  mockSessionId = 'TEST-ONLY session';
  mockOrderIdParam = ORDER_ACME;
  refusal = () => undefined;
  storage = createMemoryStorage().storage;
  queryClient = createTestQueryClient();
  fetchMock.mockImplementation(async (input) => serve(new URL(String(input))));
  transport = createApiClient('http://api.test', { fetch: fetchMock });
});
afterEach(() => {
  AppState.currentState = appStateBefore;
  // The whole journey is read-only and every request was one a typed fixture serves.
  expect(requests().filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(unexpectedRequests).toEqual([]);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('%s layout (%ipx)', (layout, width) => {
  const isWide = layout === 'wide';
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('walks Orders → detail → fulfilment and payment history → Products → Inventory → stock history without a write', async () => {
    await render(<JourneyHost />, { wrapper: SessionWrapper });

    // Orders list, then the order's detail through the real typed GET.
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000101' }));
    expect(await screen.findByRole('header', { name: 'Order ORD-000101' })).toBeOnTheScreen();
    expect(requestsTo(ACME, `orders/${ORDER_ACME}`)).toHaveLength(1);
    expect(Object.fromEntries(requestsTo(ACME, 'orders')[0]!.url.searchParams)).toMatchObject({
      limit: '25',
    });

    // Fulfilment is shown as the server recorded it; the missing tracking UI is stated, not invented.
    const method = screen.getByTestId('fulfilment-method');
    expect(within(method).getByText('Courier')).toBeOnTheScreen();
    expect(within(screen.getByTestId('fulfilment-status')).getByText('Shipped')).toBeOnTheScreen();
    expect(
      screen.getByText('Tracking and carrier details are not available yet.')
    ).toBeOnTheScreen();
    expect(screen.getByText('TEST-ONLY Recipient')).toBeOnTheScreen();

    // The payment position is the server summary, per order.
    expect(within(screen.getByTestId('payment-paid')).getByText('₹200.00')).toBeOnTheScreen();
    expect(within(screen.getByTestId('payment-refunded')).getByText('₹50.00')).toBeOnTheScreen();
    expect(within(screen.getByTestId('payment-net')).getByText('₹150.00')).toBeOnTheScreen();
    expect(within(screen.getByTestId('payment-remaining')).getByText('₹90.00')).toBeOnTheScreen();

    // Narrow stacks the steps and money first; wide moves the order contents to the main column.
    expect(sectionOrder()).toEqual(
      isWide
        ? [
            'order-items',
            'order-customer',
            'order-state-summary',
            'order-actions',
            'order-totals',
            'order-payment',
            'order-return',
          ]
        : [
            'order-actions',
            'order-totals',
            'order-payment',
            'order-return',
            'order-items',
            'order-customer',
            'order-state-summary',
          ]
    );

    // A read-only member sees steps disabled and no ledger form; nothing can write.
    const stepButtons = screen
      .getAllByTestId(/^order-action-[a-z]/)
      .filter((node) => !/success|error/.test(String(node.props.testID)));
    expect(stepButtons.length).toBeGreaterThan(0);
    for (const button of stepButtons) expect(button).toBeDisabled();
    expect(screen.getByTestId('order-step-role-note')).toBeOnTheScreen();
    for (const kind of ['payment', 'refund']) {
      expect(
        within(screen.getByTestId(`ledger-${kind}-unavailable`)).getByText(
          'Your role cannot record this.'
        )
      ).toBeOnTheScreen();
    }

    // Payment history is read only when asked for, in recorded order, and pages with the server cursor.
    expect(requestsTo(ACME, `orders/${ORDER_ACME}/payment-history`)).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'View payment history' }));
    expect(await screen.findByText('Payment · UPI')).toBeOnTheScreen();
    expect(screen.getByText('Payment · Cash on delivery')).toBeOnTheScreen();
    expect(screen.getAllByText(new RegExp(`· Member ${MEMBER.slice(0, 8)}$`))).toHaveLength(2);
    const [firstHistory] = requestsTo(ACME, `orders/${ORDER_ACME}/payment-history`);
    expect(Object.fromEntries(firstHistory!.url.searchParams)).toEqual({ limit: '25' });
    await fireEvent.press(screen.getByRole('button', { name: 'Load more entries' }));
    expect(await screen.findByText('Refund · Cash')).toBeOnTheScreen();
    expect(
      Object.fromEntries(
        requestsTo(ACME, `orders/${ORDER_ACME}/payment-history`)[1]!.url.searchParams
      )
    ).toEqual({ limit: '25', cursor: PAYMENT_TWO });
    expect(screen.queryByRole('button', { name: 'Load more entries' })).toBeNull();

    // Back returns to the list, with the detail and its private history gone.
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('button', { name: 'Open order ORD-000101' })).toBeOnTheScreen();
    expect(screen.queryByText('Refund · Cash')).toBeNull();

    // Products: catalog, then one product's variants with server stock figures.
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: go to products' }));
    await fireEvent.press(
      await screen.findByRole('button', { name: 'View variants for TEST-ONLY Linen shirt' })
    );
    expect(await screen.findByText('Blue / M')).toBeOnTheScreen();
    if (isWide) expect(screen.getByText('SKU: LIN-BLU-M')).toBeOnTheScreen();
    else expect(screen.queryByText(/SKU: /)).toBeNull();
    expect(
      Object.fromEntries(requestsTo(ACME, 'products/variants')[0]!.url.searchParams)
    ).toMatchObject({
      limit: '25',
      productId: PRODUCT_ACME,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Back to products' }));
    expect(await screen.findByRole('header', { name: 'Products' })).toBeOnTheScreen();

    // Inventory: the stock list, then one variant's history filtered by that variant.
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: go to inventory' }));
    const variantRow = await screen.findByRole('button', { name: /Blue \/ M\. On hand/ });
    if (isWide) {
      expect(screen.getByLabelText('Variant details')).toBeOnTheScreen();
      expect(screen.getByText('Select a variant to see its stock details.')).toBeOnTheScreen();
    } else {
      expect(screen.queryByLabelText('Variant details')).toBeNull();
      expect(screen.queryByTestId('bottom-sheet-surface')).toBeNull();
    }
    await fireEvent.press(variantRow);
    if (!isWide) expect(await screen.findByTestId('bottom-sheet-surface')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Selected variant stock details')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Adjust stock' })).toBeNull();
    await fireEvent.press(await screen.findByRole('button', { name: 'View history' }));
    expect(await screen.findByText('Order: ORD-000101')).toBeOnTheScreen();
    // Order links need orders.read; notes need products.write and actors members.view, so this read-only member sees neither.
    expect(screen.getByText('On hand change: +3')).toBeOnTheScreen();
    expect(screen.queryByText(/Note:/)).toBeNull();
    expect(screen.queryByText(/Recorded by:/)).toBeNull();
    expect(
      Object.fromEntries(requestsTo(ACME, 'inventory/stock-movements')[0]!.url.searchParams)
    ).toEqual({
      limit: '25',
      variantId: VARIANT_ACME,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Back to inventory' }));
    expect(await screen.findByRole('header', { name: 'Inventory' })).toBeOnTheScreen();
    expect(screen.queryByText('On hand change: +3')).toBeNull();
  });

  it('opens the same order from the /orders/:orderId route entry, reads its payment history and returns to the inbox when there is no history', async () => {
    mockCanGoBack.mockReturnValue(false);
    await render(<OrderDetailRoute />, { wrapper: SessionWrapper });
    expect(await screen.findByRole('header', { name: 'Order ORD-000101' })).toBeOnTheScreen();
    expect(within(screen.getByTestId('fulfilment-status')).getByText('Shipped')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'View payment history' }));
    expect(await screen.findByText('Payment · UPI')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to orders' }));
    expect(mockReplace).toHaveBeenCalledWith('/inbox');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('drops every Acme row, detail and cache entry on a workspace switch and refuses what Globex may not read', async () => {
    await render(<JourneyHost />, { wrapper: SessionWrapper });
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000101' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'View payment history' }));
    expect(await screen.findByText('Payment · UPI')).toBeOnTheScreen();
    expect(cachedKeysMentioning(ACME).length).toBeGreaterThan(0);
    const callsBeforeSwitch = fetchMock.mock.calls.length;

    await fireEvent.press(screen.getByRole('button', { name: 'Test host: switch to Globex' }));

    // Globex's own list replaces everything Acme had; no Acme text, request or cache entry survives.
    expect(await screen.findByRole('button', { name: 'Open order ORD-000202' })).toBeOnTheScreen();
    expect(screen.queryByText(/ORD-000101/)).toBeNull();
    expect(screen.queryByText('Payment · UPI')).toBeNull();
    expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
    const afterSwitch = requests().slice(callsBeforeSwitch);
    expect(afterSwitch.length).toBeGreaterThan(0);
    expect(
      afterSwitch.every(({ url }) => url.pathname.startsWith(`/api/workspaces/${GLOBEX}/`))
    ).toBe(true);
    await waitFor(() => expect(cachedKeysMentioning(ACME)).toEqual([]));
    expect(cachedKeysMentioning(GLOBEX).length).toBeGreaterThan(0);

    // Globex's member has no products.read: Products and Inventory refuse locally and send nothing.
    const callsBeforeCatalog = fetchMock.mock.calls.length;
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: go to products' }));
    expect(
      await screen.findByText('You do not have access to products in this workspace.')
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: go to inventory' }));
    expect(
      await screen.findByText('You do not have access to inventory in this workspace.')
    ).toBeOnTheScreen();
    expect(fetchMock.mock.calls).toHaveLength(callsBeforeCatalog);

    // Switching back reads Acme from the server again: its orders list was loaded once before the switch and is requested a second time now.
    expect(requestsTo(ACME, 'orders')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: switch to Acme' }));
    expect(await screen.findByRole('button', { name: /Blue \/ M\. On hand/ })).toBeOnTheScreen();
    expect(cachedKeysMentioning(GLOBEX)).toEqual([]);
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: go to orders' }));
    expect(await screen.findByRole('button', { name: 'Open order ORD-000101' })).toBeOnTheScreen();
    expect(requestsTo(ACME, 'orders')).toHaveLength(2);
  });

  it('shows Globex pickup fulfilment as a handover, not a parcel', async () => {
    await render(<JourneyHost />, { wrapper: SessionWrapper });
    await screen.findByRole('button', { name: 'Open order ORD-000101' });
    await fireEvent.press(screen.getByRole('button', { name: 'Test host: switch to Globex' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000202' }));
    expect(await screen.findByRole('header', { name: 'Order ORD-000202' })).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('fulfilment-method')).getByText('Customer pickup')
    ).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('fulfilment-status')).getByText('Ready for handover')
    ).toBeOnTheScreen();
    expect(screen.queryByText('Tracking and carrier details are not available yet.')).toBeNull();
    expect(screen.queryByTestId('order-address')).toBeNull();
  });

  describe('server refusals', () => {
    // Puts a workspaces list in the cache so an invalidation after a refusal can be observed.
    const seedWorkspaces = () => queryClient.setQueryData(WORKSPACES_QUERY_KEY, WORKSPACES);
    // Whether the workspaces list was marked stale, which is how the app refreshes permissions after a refusal.
    const isInvalidated = () => queryClient.getQueryState(WORKSPACES_QUERY_KEY)?.isInvalidated;

    it('fails the order list closed on a real 403, shows no cached row and refreshes permissions', async () => {
      seedWorkspaces();
      refusal = (workspaceId, route) =>
        workspaceId === ACME && route === 'orders' ? 403 : undefined;
      await render(<JourneyHost />, { wrapper: SessionWrapper });
      expect(
        await screen.findByText('Order access changed. Reopen the workspace and try again.')
      ).toBeOnTheScreen();
      expect(screen.queryByText(/ORD-000101/)).toBeNull();
      await waitFor(() => expect(isInvalidated()).toBe(true));
      // Another workspace is a new authorization visit and still works.
      await fireEvent.press(screen.getByRole('button', { name: 'Test host: switch to Globex' }));
      expect(
        await screen.findByRole('button', { name: 'Open order ORD-000202' })
      ).toBeOnTheScreen();
    });

    it('hides an order whose detail read is refused, with no stale detail or payment history', async () => {
      seedWorkspaces();
      refusal = (workspaceId, route) =>
        workspaceId === ACME && route === `orders/${ORDER_ACME}` ? 403 : undefined;
      await render(<JourneyHost />, { wrapper: SessionWrapper });
      await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000101' }));
      expect(
        await screen.findByText('Order access changed. Reopen the workspace and try again.')
      ).toBeOnTheScreen();
      expect(screen.queryByRole('header', { name: 'Order ORD-000101' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'View payment history' })).toBeNull();
      expect(requestsTo(ACME, `orders/${ORDER_ACME}/payment-history`)).toHaveLength(0);
      await waitFor(() => expect(isInvalidated()).toBe(true));
    });

    it('closes the whole order detail when its payment history read is refused', async () => {
      seedWorkspaces();
      refusal = (workspaceId, route) =>
        workspaceId === ACME && route === `orders/${ORDER_ACME}/payment-history` ? 403 : undefined;
      await render(<JourneyHost />, { wrapper: SessionWrapper });
      await fireEvent.press(await screen.findByRole('button', { name: 'Open order ORD-000101' }));
      await fireEvent.press(await screen.findByRole('button', { name: 'View payment history' }));
      expect(
        await screen.findByText('Order access changed. Reopen the workspace and try again.')
      ).toBeOnTheScreen();
      expect(screen.queryByRole('header', { name: 'Order ORD-000101' })).toBeNull();
      expect(screen.queryByText(/Payment · /)).toBeNull();
      expect(screen.queryByText('TEST-ONLY Recipient')).toBeNull();
      await waitFor(() => expect(isInvalidated()).toBe(true));
    });

    it('closes inventory when the stock history read is refused and refreshes permissions', async () => {
      seedWorkspaces();
      refusal = (workspaceId, route) =>
        workspaceId === ACME && route === 'inventory/stock-movements' ? 403 : undefined;
      await render(<JourneyHost />, { wrapper: SessionWrapper });
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Test host: go to inventory' })
      );
      await screen.findByRole('button', { name: /Blue \/ M\. On hand/ });
      await fireEvent.press(screen.getByRole('button', { name: 'View all stock history' }));
      expect(
        await screen.findByText('You do not have access to inventory in this workspace.')
      ).toBeOnTheScreen();
      expect(screen.queryByText('Order: ORD-000101')).toBeNull();
      expect(screen.queryByRole('button', { name: /On hand/ })).toBeNull();
      await waitFor(() => expect(isInvalidated()).toBe(true));
    });

    it.each([
      ['products', 'products', 'products', 'You do not have access to products in this workspace.'],
      [
        'inventory',
        'products/variants',
        'inventory',
        'You do not have access to inventory in this workspace.',
      ],
    ])(
      'closes %s on a real 403 and shows no loaded stock',
      async (_label, route, host, message) => {
        refusal = (workspaceId, requested) =>
          workspaceId === ACME && requested === route ? 403 : undefined;
        await render(<JourneyHost />, { wrapper: SessionWrapper });
        await fireEvent.press(
          await screen.findByRole('button', { name: `Test host: go to ${host}` })
        );
        expect(await screen.findByText(message)).toBeOnTheScreen();
        expect(screen.queryByText(/TEST-ONLY Linen shirt/)).toBeNull();
        expect(screen.queryByRole('button', { name: /On hand/ })).toBeNull();
      }
    );
  });
});
