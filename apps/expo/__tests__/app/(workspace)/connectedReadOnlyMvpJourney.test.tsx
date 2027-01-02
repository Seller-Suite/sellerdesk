import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
// Synthetic mounted route acceptance for the missing customer → existing order → Inbox journey.
// The existing readOnlyJourney suite covers the full Orders/fulfilment/payment/catalog/inventory flow;
// this suite joins those read surfaces to actual workspace-list/selection ownership and private customer/chat reads.
// Only navigation, session and the HTTP server are synthetic: no provider, invoice, payment, stock or customer writes.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  compatibleOrderDetailResponseSchema,
  customerDirectoryDetailSchema,
  customerDirectoryListResponseSchema,
  inboxChannelRosterPageSchema,
  inboxConversationDetailSchema,
  inboxConversationsPageSchema,
  listWorkspacesResponseSchema,
  paymentHistoryResponseSchema,
  timelineItemSchema,
  WindowState,
  WorkspaceRole,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';
import { Dimensions, Pressable, Text } from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';
import InboxRoute from '@/app/(workspace)/inbox';
import OrderDetailRoute from '@/app/(workspace)/orders/[orderId]';
import { NO_WORKSPACES } from '@/shell/constants';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { useWorkspaces } from '@/workspaces/hooks/useWorkspaces';

import { TEST_CUSTOMER_ID, TEST_DETAIL, TEST_ORDER_ID } from '../../utils/customerFixtures';
import { buildConversation, buildMessage, setAppState, uuid } from '../../utils/fakeInboxServer';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';
import { createMirroredSessionAtom } from '../../utils/selectionAuthority';

const ACME = uuid(8001);
const GLOBEX = uuid(8002);
const CONVERSATION = uuid(8011);
const MEMBER = uuid(8012);
const USER = 'TEST-ONLY seller';
const SESSION = 'TEST-ONLY session';
const PRIVATE_MESSAGE = 'TEST-ONLY private timeline message';
const PRIVATE_PREVIEW = 'TEST-ONLY conversation preview';
const CUSTOMER_NAME = TEST_DETAIL.displayName;
const ORDER_NUMBER = TEST_DETAIL.orders!.recent[0]!.orderNumber;
const ORDER_PAYMENT = {
  paidMinor: 40000,
  refundedMinor: 5000,
  netPaidMinor: 35000,
  remainingMinor: 85000,
};
const WORKSPACES: WorkspaceListItem[] = [
  {
    id: ACME,
    name: 'TEST-ONLY Acme',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.AGENT,
    permissions: ['inbox.read', 'orders.read', 'products.read'],
  },
  {
    id: GLOBEX,
    name: 'TEST-ONLY Globex',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.AGENT,
    permissions: ['orders.read'],
  },
];
const conversation = buildConversation(8011, {
  id: CONVERSATION,
  customer: { id: TEST_CUSTOMER_ID, displayName: CUSTOMER_NAME },
  lastMessagePreview: PRIVATE_PREVIEW,
});
const message = buildMessage(8012, CONVERSATION, { content: PRIVATE_MESSAGE });
const order = compatibleOrderDetailResponseSchema.parse({
  order: {
    id: TEST_ORDER_ID,
    version: 1,
    orderNumber: ORDER_NUMBER,
    customerId: TEST_CUSTOMER_ID,
    conversationId: CONVERSATION,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'partially_paid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'pickup',
    items: [
      {
        lineId: uuid(8020),
        variantId: uuid(8021),
        productName: 'TEST-ONLY linen',
        variantLabel: null,
        sku: null,
        quantity: 1,
        unitPriceMinor: 120000,
        taxBasisPoints: 0,
        discountMinor: 0,
        grossMinor: 120000,
        netMinor: 120000,
        taxMinor: 0,
        totalMinor: 120000,
      },
    ],
    totals: {
      subtotalMinor: 120000,
      discountMinor: 0,
      taxMinor: 0,
      shippingMinor: 0,
      totalMinor: 120000,
    },
    shippingAddress: null,
    notes: null,
    createdAt: '2026-02-01T08:00:00.000Z',
    updatedAt: '2026-02-01T10:00:00.000Z',
    payment: ORDER_PAYMENT,
  },
});
const counts = { all: 1, unread: 1, needsAction: 1, resolved: 0, currentMemberId: MEMBER };
const customerList = customerDirectoryListResponseSchema.parse({
  items: [
    {
      customerId: TEST_CUSTOMER_ID,
      displayName: CUSTOMER_NAME,
      phoneLast4: TEST_DETAIL.phoneLast4,
    },
  ],
  nextCursor: null,
});
const customer = customerDirectoryDetailSchema.parse(TEST_DETAIL);
const protocol = 'http://api.test';

type Session = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
};
let mockSession: Session;
let queryClient: QueryClient;
let client: ReturnType<typeof createApiClient>;
let storage: ReturnType<typeof createMemoryStorage>['storage'];
let timelineHold: Promise<Response> | undefined;
let listHold: Promise<Response> | undefined;
let customerRefused: boolean;
// When set, the server resolves this session to a different member than the one it proved, so every read naming the proved member is refused.
let memberDrifted: boolean;
const unexpected: string[] = [];
const requests: {
  url: URL;
  method: string;
  cache?: RequestCache;
  body?: unknown;
  expectedMember?: string;
}[] = [];
const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();

const mockAuthority = createInboxAuthorityFixture({
  readSession: () => mockSession,
  readWorkspace: () => ({ isSelectionReady: false }),
  readClient: () => client,
});
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockAuthority.connection,
}));
const mockSdkSession = createMirroredSessionAtom(() => mockSession);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    signOut: jest.fn(),
    $store: {
      atoms: {
        get session() {
          return mockSdkSession.atom;
        },
      },
    },
  },
}));
jest.mock('expo-router', () => ({
  router: { canGoBack: () => false, back: jest.fn(), replace: jest.fn() },
  useLocalSearchParams: () => ({ orderId: '00000000-0000-4000-8000-0000000000a1' }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useNavigation: () => mockAuthority.navigation,
}));
// Shell navigation itself is represented by the test host, not a second mock of the workspace selection/auth logic.
jest.mock('@/shell/shellHeader', () => ({ ShellHeader: () => null }));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
function forbidden() {
  return reply({ error: { code: 'forbidden', message: 'TEST-ONLY private refusal' } }, 403);
}
function timelineResponse() {
  return reply({ items: [timelineItemSchema.parse({ kind: 'message', message })], cursor: null });
}
function listResponse() {
  return reply(inboxConversationsPageSchema.parse({ items: [conversation], cursor: null, counts }));
}
function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** The only transport substitute is an allowlisted synthetic HTTP server. All accepted responses use the real contracts. */
async function serve(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  const expectedMember = new Headers(init?.headers).get('x-expected-member-id') ?? undefined;
  requests.push({ url, method, cache: init?.cache, body, expectedMember });
  if (url.pathname === '/api/workspaces' && method === 'GET')
    return reply(listWorkspacesResponseSchema.parse({ workspaces: WORKSPACES }));
  const prefix = `/api/workspaces/${ACME}/`;
  if (url.pathname.startsWith(prefix)) {
    const path = url.pathname.slice(prefix.length);
    if (path === 'customers/search' && method === 'POST')
      return customerRefused ? forbidden() : reply(customerList);
    if (path === `customers/${TEST_CUSTOMER_ID}` && method === 'GET') return reply(customer);
    if (path === `orders/${TEST_ORDER_ID}` && method === 'GET') return reply(order);
    if (path === `orders/${TEST_ORDER_ID}/payment-history` && method === 'GET')
      return reply(
        paymentHistoryResponseSchema.parse({
          items: [
            {
              id: uuid(8031),
              kind: 'payment',
              amountMinor: 40000,
              method: 'upi',
              recordedByMemberId: MEMBER,
              recordedAt: '2026-02-01T09:00:00.000Z',
            },
            {
              id: uuid(8032),
              kind: 'refund',
              amountMinor: 5000,
              method: 'cash',
              recordedByMemberId: MEMBER,
              recordedAt: '2026-02-01T10:00:00.000Z',
            },
          ],
          nextCursor: null,
        })
      );
    if (path === 'write-capabilities' && method === 'GET')
      return reply(
        workspaceWriteCapabilitiesSchema.parse({
          workspaceId: ACME,
          memberId: MEMBER,
          currency: 'INR',
          permissions: WORKSPACES[0]!.permissions,
          canCreateOrder: false,
          canCreateProduct: false,
          canAdjustStock: false,
        })
      );
    // A read that names a member other than the one the server resolved is the same not-found a non-member gets.
    if (
      path.startsWith('inbox/conversations') &&
      method === 'GET' &&
      memberDrifted &&
      requests.at(-1)?.expectedMember
    )
      return reply(
        { error: { code: 'workspace_not_found', message: 'Workspace not found.' } },
        404
      );
    if (path === 'inbox/channels' && method === 'GET')
      return reply(
        inboxChannelRosterPageSchema.parse({ workspaceId: ACME, items: [], cursor: null })
      );
    if (path === 'inbox/conversations' && method === 'GET') {
      const held = listHold;
      listHold = undefined;
      return held ?? listResponse();
    }
    if (path === `inbox/conversations/${CONVERSATION}` && method === 'GET')
      return reply(
        inboxConversationDetailSchema.parse({
          ...conversation,
          lastReadMessageId: null,
          forcedUnread: false,
          needsActionManual: false,
          window: { state: WindowState.OPEN, expiresAt: '2026-12-31T10:00:00.000Z' },
        })
      );
    if (path === `inbox/conversations/${CONVERSATION}/timeline` && method === 'GET') {
      const held = timelineHold;
      timelineHold = undefined;
      return held ?? timelineResponse();
    }
  }
  unexpected.push(`${method} ${url.pathname}`);
  return reply({ error: { code: 'not_found', message: 'Unexpected synthetic route' } }, 404);
}
function fromAcme(path: string) {
  return requests.filter(({ url }) => url.pathname === `/api/workspaces/${ACME}/${path}`);
}

/** Uses the real current workspace-list reader, host binding, selection and private route screens under one cache. */
function WorkspaceReadHost({ children }: PropsWithChildren) {
  const userId = mockSession.data?.user.id;
  const list = useWorkspaces({ enabled: true, userId });
  return (
    <WorkspaceProvider userId={userId} workspaces={list.data ?? NO_WORKSPACES} storage={storage}>
      {children}
    </WorkspaceProvider>
  );
}
function Provider({ children }: PropsWithChildren) {
  const settled = Boolean(
    !mockSession.isPending &&
    !mockSession.isRefetching &&
    !mockSession.error &&
    mockSession.data?.session.userId === mockSession.data?.user.id &&
    mockSession.data?.user.id
  );
  const root = mockAuthority.root();
  return (
    <RootSessionDispatchProvider proof={root.proof} isCurrent={root.isCurrent}>
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <ToastProvider>
          <QueryClientProvider client={queryClient}>
            <ApiClientProvider client={client}>
              <WorkspaceSelectionHostProvider
                sessionId={mockSession.data?.session.id}
                client={client}
                isSettled={settled}
              >
                <WorkspaceReadHost>{children}</WorkspaceReadHost>
              </WorkspaceSelectionHostProvider>
            </ApiClientProvider>
          </QueryClientProvider>
        </ToastProvider>
      </ThemeModeProvider>
    </RootSessionDispatchProvider>
  );
}
function JourneyHost() {
  const [route, setRoute] = useState<'customers' | 'order' | 'inbox'>('customers');
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  return (
    <>
      {(['customers', 'order', 'inbox'] as const).map((name) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Test host: ${name}`}
          key={name}
          onPress={() => setRoute(name)}
        >
          <Text>{name}</Text>
        </Pressable>
      ))}
      {workspaces.map((workspace) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Test host: switch ${workspace.name}`}
          key={workspace.id}
          onPress={() => selectWorkspace(workspace.id)}
        >
          <Text>{workspace.name}</Text>
        </Pressable>
      ))}
      {route === 'customers' ? (
        <CustomersRoute />
      ) : route === 'order' ? (
        <OrderDetailRoute />
      ) : (
        <InboxRoute />
      )}
    </>
  );
}
const go = async (route: string) =>
  fireEvent.press(screen.getByRole('button', { name: `Test host: ${route}` }));
const choose = async (name: string) =>
  fireEvent.press(screen.getByRole('button', { name: `Test host: switch TEST-ONLY ${name}` }));
const customerButton = () => screen.findByRole('button', { name: `View ${CUSTOMER_NAME}` });
const openCustomer = async () => fireEvent.press(await customerButton());
const conversationRow = () => screen.findByTestId(`conversation-row-${CONVERSATION}`);
const openThread = async () => fireEvent.press(await conversationRow());

const beforeWindow = Dimensions.get('window');
const beforeScreen = Dimensions.get('screen');
beforeEach(() => {
  requests.length = unexpected.length = 0;
  timelineHold = listHold = undefined;
  customerRefused = false;
  memberDrifted = false;
  mockSession = {
    data: { user: { id: USER }, session: { id: SESSION, userId: USER } },
    isPending: false,
    isRefetching: false,
    error: null,
  };
  storage = createMemoryStorage().storage;
  queryClient = createTestQueryClient();
  fetchMock.mockImplementation(serve);
  client = createApiClient(protocol, { fetch: fetchMock, auth: { usesBrowserCookies: true } });
  onlineManager.setOnline(true);
  setAppState('active');
});
afterEach(() => {
  // Both customer-search POST and all GETs are read-only. Any mutation, provider route or foreign workspace call fails the test.
  expect(unexpected).toEqual([]);
  expect(
    requests.filter(
      ({ method, url }) =>
        method !== 'GET' &&
        !(method === 'POST' && url.pathname === `/api/workspaces/${ACME}/customers/search`)
    )
  ).toEqual([]);
  expect(requests.every(({ cache }) => cache === 'no-store')).toBe(true);
  queryClient.clear();
  onlineManager.setOnline(true);
});
afterAll(() => Dimensions.set({ window: beforeWindow, screen: beforeScreen }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
] as const)('%s connected read-only journey', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));
  it('uses one authorized workspace list, reads the customer and existing order, and opens the corresponding received conversation without writing', async () => {
    await render(<JourneyHost />, { wrapper: Provider });
    await openCustomer();
    expect(await screen.findByLabelText('Total orders: 2')).toBeOnTheScreen();
    expect(screen.getByText(ORDER_NUMBER)).toBeOnTheScreen();
    expect(fromAcme('customers/search')).toHaveLength(1);
    expect(fromAcme('customers/search')[0]?.url.search).toBe('');
    expect(fromAcme('customers/search')[0]?.body).toEqual({});
    // The customer summary is read-only, not an invented clickable order link. Navigate to the actual existing order route explicitly.
    await go('order');
    expect(await screen.findByRole('header', { name: `Order ${ORDER_NUMBER}` })).toBeOnTheScreen();
    expect(fromAcme('write-capabilities')).toHaveLength(1);
    expect(within(screen.getByTestId('payment-net')).getByText('₹350.00')).toBeOnTheScreen();
    expect(within(screen.getByTestId('payment-remaining')).getByText('₹850.00')).toBeOnTheScreen();
    expect(fromAcme(`orders/${TEST_ORDER_ID}/payment-history`)).toHaveLength(0);
    await fireEvent.press(screen.getByRole('button', { name: 'View payment history' }));
    expect(await screen.findByText('Payment · UPI')).toBeOnTheScreen();
    expect(screen.getByText('Refund · Cash')).toBeOnTheScreen();
    await go('inbox');
    expect(screen.queryByText('Refund · Cash')).toBeNull();
    await conversationRow();
    expect(screen.getByLabelText('1 unread')).toBeOnTheScreen();
    await openThread();
    expect(await screen.findByText(PRIVATE_MESSAGE)).toBeOnTheScreen();
    expect(fromAcme(`inbox/conversations/${CONVERSATION}/timeline`)).toHaveLength(1);
    expect(requests.filter(({ url }) => url.pathname === '/api/workspaces')).toHaveLength(1);
    // Both the direct order and Inbox independently proved the same canonical member; every Inbox read names it.
    expect(fromAcme('write-capabilities')).toHaveLength(2);
    const conversationReads = requests.filter(({ url }) =>
      url.pathname.startsWith(`/api/workspaces/${ACME}/inbox/conversations`)
    );
    expect(conversationReads.length).toBeGreaterThanOrEqual(3);
    expect(conversationReads.map(({ expectedMember }) => expectedMember)).toEqual(
      conversationReads.map(() => MEMBER)
    );
  });
  it('shows nothing private once the server resolves this session to a different member than the one it proved', async () => {
    await render(<JourneyHost />, { wrapper: Provider });
    await customerButton();
    await go('inbox');
    await conversationRow();
    await openThread();
    expect(await screen.findByText(PRIVATE_MESSAGE)).toBeOnTheScreen();
    memberDrifted = true;
    // On a narrow screen the open thread hides the list, so go back to it before refreshing.
    const back = screen.queryByRole('button', { name: 'Back to conversations' });
    if (back) await fireEvent.press(back);
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('inbox-access-changed')).toBeOnTheScreen();
    expect(screen.queryByText(PRIVATE_MESSAGE)).toBeNull();
    expect(screen.queryByText(PRIVATE_PREVIEW)).toBeNull();
  });
  it('drops held prior-tenant timeline after a real selection switch and reads fresh when the authorized workspace returns', async () => {
    await render(<JourneyHost />, { wrapper: Provider });
    await customerButton();
    await go('inbox');
    const old = deferredResponse();
    timelineHold = old.promise;
    await openThread();
    await waitFor(() =>
      expect(fromAcme(`inbox/conversations/${CONVERSATION}/timeline`)).toHaveLength(1)
    );
    await choose('Globex');
    expect(
      await screen.findByText('You do not have access to the inbox in this workspace.')
    ).toBeOnTheScreen();
    await act(async () => old.resolve(timelineResponse()));
    expect(screen.queryByText(PRIVATE_MESSAGE)).toBeNull();
    expect(screen.queryByText(PRIVATE_PREVIEW)).toBeNull();
    await go('customers');
    expect(
      await screen.findByText('You do not have access to customers in this workspace.')
    ).toBeOnTheScreen();
    await choose('Acme');
    await customerButton();
    expect(fromAcme('customers/search')).toHaveLength(2);
    await go('inbox');
    await openThread();
    expect(await screen.findByText(PRIVATE_MESSAGE)).toBeOnTheScreen();
    expect(fromAcme(`inbox/conversations/${CONVERSATION}/timeline`)).toHaveLength(2);
  });
  it('keeps a real customer search refusal private and refreshes only the existing workspace authority', async () => {
    await render(<JourneyHost />, { wrapper: Provider });
    await customerButton();
    customerRefused = true;
    await fireEvent.changeText(screen.getByLabelText('Search customers'), 'TEST-ONLY search');
    expect(fromAcme('customers/search')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(
      await screen.findByText('You do not have access to customers in this workspace.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: `View ${CUSTOMER_NAME}` })).toBeNull();
    expect(screen.queryByText('TEST-ONLY private refusal')).toBeNull();
    expect(fromAcme('customers/search')[1]?.url.search).toBe('');
    expect(fromAcme('customers/search')[1]?.body).toEqual({ search: 'TEST-ONLY search' });
    await waitFor(() =>
      expect(
        requests.filter(({ url }) => url.pathname === '/api/workspaces').length
      ).toBeGreaterThan(1)
    );
  });
  it('hides private Inbox rows offline and on unsettled session, recovering only through fresh typed reads', async () => {
    const view = await render(<JourneyHost />, { wrapper: Provider });
    await customerButton();
    await go('inbox');
    await conversationRow();
    await act(async () => onlineManager.setOnline(false));
    expect(
      await screen.findByText(
        'You appear to be offline. Messages are hidden until the connection returns.'
      )
    ).toBeOnTheScreen();
    expect(screen.queryByText(PRIVATE_PREVIEW)).toBeNull();
    const held = deferredResponse();
    listHold = held.promise;
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(fromAcme('inbox/conversations')).toHaveLength(2));
    expect(screen.queryByText(PRIVATE_PREVIEW)).toBeNull();
    await act(async () => held.resolve(listResponse()));
    await conversationRow();
    mockSession = { ...mockSession, isRefetching: true };
    await view.rerender(<JourneyHost />);
    expect(screen.queryByText(PRIVATE_PREVIEW)).toBeNull();
    mockSession = { ...mockSession, isRefetching: false };
    await view.rerender(<JourneyHost />);
    await conversationRow();
    expect(fromAcme('inbox/conversations')).toHaveLength(3);
  });
});
