import { ApiError, ApiClientProvider, type ApiClient } from '@repo/api-client';
import type { CustomerErasureImpactResponse } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren, type ComponentType } from 'react';
import { createOrderDirectoryAuthorityFixture } from '../utils/orderDirectoryAuthorityFixture';
import {
  createErasureFeatureTransport,
  ERASURE_TEST_MEMBER,
  ERASURE_TEST_USER,
  installErasureForegroundFixture,
} from '../utils/erasureAuthorityFixture';
import * as ReactNative from 'react-native';

import CustomersRoute from '@/app/(workspace)/customers';

import {
  TEST_CUSTOMER_ID,
  TEST_DETAIL,
  TEST_LIST_PAGE,
  TEST_OTHER_CUSTOMER_ID,
} from '../utils/customerFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
jest.mock('@/lib/apiUrl', () => ({ resolveApiUrl: () => 'https://synthetic.invalid' }));

let mockWorkspace: { id: string; permissions: string[] } | undefined;
let mockSelectionReady: boolean;
let mockUserId: string | undefined;
let mockSessionId: string | undefined;
let mockSessionUserId: string | undefined;
let mockPending: boolean;
let mockRefetching: boolean;
let mockApiClient: ApiClient;
const mockList = jest.fn();
const mockDetail = jest.fn();
const mockErasure = jest.fn();
let mockAuthority: ReturnType<typeof createOrderDirectoryAuthorityFixture>;
let Root: ComponentType<PropsWithChildren>;
let restoreForeground: () => void;
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockAuthority.selection,
  }),
}));
function mockSnapshot() {
  return {
    isPending: mockPending,
    isRefetching: mockRefetching,
    error: undefined,
    data: mockUserId
      ? { user: { id: mockUserId }, session: { id: mockSessionId, userId: mockSessionUserId } }
      : undefined,
  };
}
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: mockSnapshot,
    getCookie: () => 'synthetic cookie',
    get $store() {
      return { atoms: { session: mockAuthority.atom } };
    },
  },
}));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () =>
    jest.requireActual('../utils/connectionFixture').routeConnection.proof,
}));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  listCustomerDirectory: (...args: unknown[]) => mockList(...args),
  getCustomerDirectoryDetail: (...args: unknown[]) => mockDetail(...args),
  getCustomerErasureImpact: (...args: unknown[]) => mockErasure(...args),
}));

// Records every Refresh handler the review renders, so a test can call an old one after its opening was retired.
const mockRefreshHandlers: (() => void)[] = [];
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const React = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.label === 'Refresh' && props.onPress) mockRefreshHandlers.push(props.onPress);
      return React.createElement(actual.Button, props);
    },
  };
});

/** The Refresh handler the review rendered last. */
function latestRefreshHandler() {
  return mockRefreshHandlers[mockRefreshHandlers.length - 1]!;
}

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const ALL_PERMISSIONS = ['inbox.read', 'orders.read', 'customers.write', 'customers.erase'];
const ASHA = { name: 'View TEST-ONLY Asha Buyer' };
const RAVI = { name: 'View TEST-ONLY Ravi Buyer' };
const REFUSAL = 'You do not have access to customers in this workspace.';
const ZERO_COUNTS = {
  orders: 0,
  shippingSnapshots: 0,
  orderNotes: 0,
  internalNotes: 0,
  orderLineSnapshots: 0,
  paymentEntries: 0,
  paymentReferences: 0,
};

/** A counts-only preview for synthetic customers; the order count is the only thing that varies. */
function preview(orders: number): CustomerErasureImpactResponse {
  return {
    counts: {
      ...ZERO_COUNTS,
      orders,
      shippingSnapshots: orders,
      orderLineSnapshots: orders,
      paymentEntries: orders,
    },
    orderHistoryBlocksErasure: orders > 0,
    execution: 'not_supported',
    financialRetentionPolicy: 'unresolved',
  };
}

/** A promise a test settles by hand, to hold a read open across a retirement. */
function deferred<Value>() {
  let resolve: (value: Value) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const transport = createErasureFeatureTransport(
  () => mockWorkspace,
  () => mockUserId
);
let client: QueryClient;

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>
        <ApiClientProvider client={mockApiClient}>
          <Root>{children}</Root>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Sets the window width the directory uses to choose between its two layouts. */
async function setWidth(width: number) {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width, height: 900, scale: 1, fontScale: 1 } });
  });
}

/** How many erasure impact answers the query cache still holds. */
function cachedReviews() {
  return client.getQueryCache().findAll({ queryKey: ['customer-privacy'] }).length;
}

/** The number of times the workspaces authorization was invalidated. */
function authorizationRefreshes(spy: jest.SpyInstance) {
  return spy.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'workspaces').length;
}

/** Opens a customer's profile from the list. */
async function openProfile(row: { name: string } = ASHA) {
  await fireEvent.press(await screen.findByRole('button', row));
}

/** The order count the review shows, or null when it shows none. */
function shownOrders() {
  return screen.queryByTestId('erasure-impact-count-orders');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockReset();
  mockDetail.mockReset();
  mockErasure.mockReset();
  mockRefreshHandlers.length = 0;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockUserId = ERASURE_TEST_USER;
  mockSessionId = 'test-session';
  mockSessionUserId = ERASURE_TEST_USER;
  mockPending = false;
  mockRefetching = false;
  mockSelectionReady = true;
  mockWorkspace = { id: WORKSPACE_ID, permissions: ALL_PERMISSIONS };
  restoreForeground = installErasureForegroundFixture();
  jest.spyOn(globalThis, 'fetch').mockImplementation(transport.fetch);
  mockApiClient = transport.client();
  mockAuthority = createOrderDirectoryAuthorityFixture(
    () =>
      mockSnapshot() as Parameters<
        typeof createOrderDirectoryAuthorityFixture
      >[0] extends () => infer R
        ? R
        : never,
    () => (mockSelectionReady ? (mockWorkspace ?? null) : null),
    () => mockApiClient
  );
  Root = mockAuthority.wrap(({ children }: PropsWithChildren) => <>{children}</>);
  mockList.mockResolvedValue(TEST_LIST_PAGE);
  mockDetail.mockImplementation(async (_client, _workspaceId, customerId: string) => ({
    ...TEST_DETAIL,
    customerId,
    displayName:
      customerId === TEST_OTHER_CUSTOMER_ID ? 'TEST-ONLY Ravi Buyer' : 'TEST-ONLY Asha Buyer',
  }));
  mockErasure.mockImplementation(async (_client, { customerId }: { customerId: string }) =>
    preview(customerId === TEST_OTHER_CUSTOMER_ID ? 1 : 2)
  );
});

afterEach(async () => {
  restoreForeground?.();
  jest.restoreAllMocks();
  await setWidth(750);
});

describe.each([
  ['desktop', 1280],
  ['narrow', 750],
])('the %s customer profile', (_layout, width) => {
  beforeEach(async () => {
    await setWidth(width);
  });

  it('shows counts only, the unresolved retention and no way to erase, from one read of the opened profile', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    expect(await screen.findByTestId('erasure-impact-review')).toBeTruthy();
    expect(screen.getByTestId('erasure-impact-count-orders')).toHaveTextContent('2');
    expect(screen.getByTestId('erasure-impact-not-supported')).toHaveTextContent(
      'Erasure cannot be run from SellerSet yet. This review changes nothing.'
    );
    expect(screen.getByTestId('erasure-impact-blocking')).toHaveTextContent(
      '2 orders are linked to this customer. Order history blocks erasure.'
    );
    expect(screen.getByTestId('erasure-impact-retention')).toHaveTextContent(
      /retention period for financial records has not been confirmed/
    );
    expect(screen.queryByRole('button', { name: /^(erase|delete|remove)/i })).toBeNull();
    expect(screen.queryByText(/outstanding/i)).toBeNull();
    // The review adds no personal data: nothing from the profile's own fields appears inside it.
    expect(screen.getByTestId('erasure-impact-review')).not.toHaveTextContent(/TEST-ONLY|0001/);
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(mockErasure.mock.calls.at(-1)?.[0]).not.toBe(mockApiClient);
    expect(mockErasure.mock.calls.at(-1)?.slice(1)).toEqual([
      { workspaceId: WORKSPACE_ID, customerId: TEST_CUSTOMER_ID },
      expect.objectContaining({
        signal: expect.anything(),
        expectedMemberId: ERASURE_TEST_MEMBER,
        isCurrent: expect.any(Function),
      }),
    ]);
  });

  it('shows no review and reads nothing without exactly customers.erase', async () => {
    mockWorkspace = {
      id: WORKSPACE_ID,
      permissions: ['inbox.read', 'orders.read', 'customers.write'],
    };
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    expect(await screen.findByLabelText('Total orders: 2')).toBeTruthy();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(screen.queryByTestId('erasure-impact-no-permission')).toBeNull();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(mockErasure).not.toHaveBeenCalled();
    expect(cachedReviews()).toBe(0);
  });

  it('reads nothing until the profile itself has loaded', async () => {
    const detail = deferred<unknown>();
    mockDetail.mockReturnValueOnce(detail.promise);
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    expect(screen.getByText('Loading customer…')).toBeTruthy();
    expect(mockErasure).not.toHaveBeenCalled();
    await act(async () => detail.resolve({ ...TEST_DETAIL }));
    expect(await screen.findByTestId('erasure-impact-review')).toBeTruthy();
    expect(mockErasure).toHaveBeenCalledTimes(1);
  });

  it('keeps nothing when the profile is closed, and every opening reads for itself', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    await waitFor(() => expect(cachedReviews()).toBe(0));

    mockErasure.mockResolvedValueOnce(preview(5));
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('5'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404])(
    'a %s on the review replaces the directory with the refusal and refreshes authorization once',
    async (status) => {
      mockErasure.mockRejectedValue(new ApiError(status, 'refused', 'TEST-ONLY leaked detail'));
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      await render(<CustomersRoute />, { wrapper: Wrapper });
      await openProfile();
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
      expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
      expect(screen.queryByRole('button', ASHA)).toBeNull();
      expect(screen.queryByText(/leaked detail/)).toBeNull();
      await waitFor(() => expect(authorizationRefreshes(invalidate)).toBe(1));
      expect(mockErasure).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cachedReviews()).toBe(0));
    }
  );

  it('a refusal the directory took first removes the counts at once and the review reads no more', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockList.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    if (width >= 1024) {
      await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Asha');
      await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    } else {
      await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
      await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Asha');
      await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(shownOrders()).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(authorizationRefreshes(invalidate)).toBe(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });

  it('a failed read is retried only by the member, and shows no server text', async () => {
    mockErasure.mockRejectedValueOnce(new ApiError(500, 'server_error', 'TEST-ONLY leaked detail'));
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    expect(await screen.findByTestId('erasure-impact-error')).toBeTruthy();
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    expect(screen.getByLabelText('Total orders: 2')).toBeTruthy();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });
});

describe('a retired opening', () => {
  beforeEach(async () => {
    await setWidth(1280);
  });

  it('switching profile preserves a genuine late refusal for the same directory authorization', async () => {
    const first = deferred<CustomerErasureImpactResponse>();
    mockErasure.mockImplementationOnce(() => first.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await screen.findByLabelText('Total orders: 2');
    await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));

    await openProfile(RAVI);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    expect(mockErasure.mock.calls.at(-1)?.[0]).not.toBe(mockApiClient);
    expect(mockErasure.mock.calls.at(-1)?.slice(1)).toEqual([
      { workspaceId: WORKSPACE_ID, customerId: TEST_OTHER_CUSTOMER_ID },
      expect.objectContaining({
        expectedMemberId: ERASURE_TEST_MEMBER,
        isCurrent: expect.any(Function),
      }),
    ]);

    await act(async () => first.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(screen.queryByRole('button', RAVI)).toBeNull();
    expect(authorizationRefreshes(invalidate)).toBe(1);
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('switching profile never shows or caches the first profile’s late counts', async () => {
    const first = deferred<CustomerErasureImpactResponse>();
    mockErasure.mockImplementationOnce(() => first.promise);
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));
    await openProfile(RAVI);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    await act(async () => first.resolve(preview(9)));
    expect(shownOrders()).toHaveTextContent('1');
    expect(screen.queryByText('9')).toBeNull();
    expect(cachedReviews()).toBe(1);
  });

  it('a Refresh handler retained from the first profile does nothing once the second is open', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const stale = latestRefreshHandler();
    await openProfile(RAVI);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    const reads = mockErasure.mock.calls.length;
    await act(async () => stale());
    expect(mockErasure).toHaveBeenCalledTimes(reads);
    expect(shownOrders()).toHaveTextContent('1');
  });

  it('opening the same profile again is a new opening: the old Refresh handler is dead and the read is fresh', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const stale = latestRefreshHandler();
    mockErasure.mockResolvedValueOnce(preview(3));
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('3'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
    await act(async () => stale());
    expect(mockErasure).toHaveBeenCalledTimes(2);
    expect(shownOrders()).toHaveTextContent('3');
  });

  it.each([
    [
      'answer',
      (read: ReturnType<typeof deferred<CustomerErasureImpactResponse>>) =>
        read.resolve(preview(9)),
    ],
    [
      'refusal',
      (read: ReturnType<typeof deferred<CustomerErasureImpactResponse>>) =>
        read.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')),
    ],
  ])(
    'reopening the same profile while its first read is in flight: the first read’s late %s is scoped to the same directory authorization',
    async (kind, settleFirst) => {
      const first = deferred<CustomerErasureImpactResponse>();
      mockErasure.mockImplementationOnce(() => first.promise);
      mockErasure.mockResolvedValueOnce(preview(3));
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      await render(<CustomersRoute />, { wrapper: Wrapper });
      await openProfile(ASHA);
      await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));
      await openProfile(ASHA);
      await waitFor(() => expect(shownOrders()).toHaveTextContent('3'));
      expect(mockErasure).toHaveBeenCalledTimes(2);

      await act(async () => settleFirst(first));
      if (kind === 'refusal') {
        expect(await screen.findByRole('alert')).toBeTruthy();
        expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
        expect(authorizationRefreshes(invalidate)).toBe(1);
        await waitFor(() => expect(cachedReviews()).toBe(0));
      } else {
        expect(screen.queryByRole('alert')).toBeNull();
        expect(shownOrders()).toHaveTextContent('3');
        expect(screen.queryByText('9')).toBeNull();
        expect(authorizationRefreshes(invalidate)).toBe(0);
        expect(cachedReviews()).toBe(1);
      }
      expect(mockErasure).toHaveBeenCalledTimes(2);
    }
  );

  it('a genuine refusal from a closed profile refuses the still-current directory authorization', async () => {
    const first = deferred<CustomerErasureImpactResponse>();
    mockErasure.mockImplementationOnce(() => first.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));
    await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Ravi');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.queryByLabelText('Total orders: 2')).toBeNull());
    await act(async () => first.reject(new ApiError(401, 'unauthorized', 'TEST-ONLY')));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(authorizationRefreshes(invalidate)).toBe(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });
});

describe('a retired visit', () => {
  beforeEach(async () => {
    await setWidth(750);
  });

  it('same identity readiness recovery retains the genuine late refusal until a distinct session', async () => {
    const first = deferred<CustomerErasureImpactResponse>();
    mockErasure.mockImplementationOnce(() => first.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));

    mockRefetching = true;
    await rerender(<CustomersRoute />);
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();

    await act(async () => first.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(authorizationRefreshes(invalidate)).toBe(1);

    mockRefetching = false;
    await rerender(<CustomersRoute />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', ASHA)).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    mockSessionId = 'new-session-after-refusal';
    await rerender(<CustomersRoute />);
    expect(await screen.findByRole('button', ASHA)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('a Refresh handler retained across the loss and return of readiness does nothing', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const stale = latestRefreshHandler();
    mockSelectionReady = false;
    await rerender(<CustomersRoute />);
    mockSelectionReady = true;
    await rerender(<CustomersRoute />);
    await screen.findByRole('button', ASHA);
    await act(async () => stale());
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
  });

  it.each([
    ['a new session', () => (mockSessionId = 'test-session-2')],
    [
      'another user',
      () => (
        (mockUserId = '55555555-5555-4555-8555-555555555555'),
        (mockSessionUserId = '55555555-5555-4555-8555-555555555555')
      ),
    ],
    ['a new API client', () => (mockApiClient = transport.client())],
    [
      'another workspace',
      () =>
        (mockWorkspace = {
          id: '44444444-4444-4444-8444-444444444444',
          permissions: ALL_PERMISSIONS,
        }),
    ],
    [
      'another permission set',
      () => (mockWorkspace = { id: WORKSPACE_ID, permissions: ['inbox.read'] }),
    ],
  ])(
    '%s retires the opening: no stale read, answer or callback survives',
    async (_label, change) => {
      const first = deferred<CustomerErasureImpactResponse>();
      mockErasure.mockImplementationOnce(() => first.promise);
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
      await openProfile(ASHA);
      await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));

      change();
      await rerender(<CustomersRoute />);
      expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
      await act(async () => first.resolve(preview(9)));
      expect(screen.queryByText('9')).toBeNull();
      expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
      await waitFor(() => expect(cachedReviews()).toBe(0));
      expect(mockErasure).toHaveBeenCalledTimes(1);
      expect(authorizationRefreshes(invalidate)).toBe(0);
    }
  );

  it('a session that stops belonging to the user reads nothing and shows nothing', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    mockSessionUserId = 'someone-else';
    await rerender(<CustomersRoute />);
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });
});

/** Re-reads the open profile, as a focus or reconnect refetch would. */
async function refetchProfile() {
  await act(async () => {
    void client.refetchQueries({ predicate: (query) => query.queryKey.includes('detail') });
  });
}

/** Goes back to the list where the layout needs it, so another profile can be pressed. */
async function leaveProfileIfNarrow(width: number) {
  if (width < 1024)
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
}

const PROFILE_FAILED = 'Could not load this customer.';

describe.each([
  ['desktop', 1280],
  ['narrow', 750],
])('the %s review follows the profile read', (_layout, width) => {
  beforeEach(async () => {
    await setWidth(width);
  });

  it('hides the counts for the whole of an in-flight re-read, drops the old read, and reads fresh after it succeeds', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const staleRefresh = latestRefreshHandler();
    const reread = deferred<unknown>();
    mockDetail.mockReturnValueOnce(reread.promise);
    await refetchProfile();
    expect(shownOrders()).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    await act(async () => staleRefresh());
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));

    mockErasure.mockResolvedValueOnce(preview(4));
    await act(async () => reread.resolve({ ...TEST_DETAIL }));
    await waitFor(() => expect(shownOrders()).toHaveTextContent('4'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('a first read still in flight when the profile is re-read never shows its late answer', async () => {
    const first = deferred<CustomerErasureImpactResponse>();
    mockErasure.mockImplementationOnce(() => first.promise);
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));
    const reread = deferred<unknown>();
    mockDetail.mockReturnValueOnce(reread.promise);
    await refetchProfile();
    await act(async () => first.resolve(preview(9)));
    expect(screen.queryByText('9')).toBeNull();
    expect(shownOrders()).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);

    await act(async () => reread.resolve({ ...TEST_DETAIL }));
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(screen.queryByText('9')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('a transient failed re-read hides the counts and reads nothing; a retry brings fresh counts', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    mockDetail.mockRejectedValueOnce(new ApiError(500, 'server_error', 'TEST-ONLY leaked detail'));
    await refetchProfile();
    expect(await screen.findByRole('alert')).toHaveTextContent(PROFILE_FAILED);
    expect(shownOrders()).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));

    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('a re-read the server refuses replaces the directory, with no counts left and one authorization refresh', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockDetail.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await refetchProfile();
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(shownOrders()).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(authorizationRefreshes(invalidate)).toBe(1));
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });

  it('a profile that answers for another customer is a failure with no counts and no read, and the next real profile works', async () => {
    mockDetail.mockResolvedValueOnce({ ...TEST_DETAIL, customerId: TEST_OTHER_CUSTOMER_ID });
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    expect(await screen.findByRole('alert')).toHaveTextContent(PROFILE_FAILED);
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(mockErasure).not.toHaveBeenCalled();
    expect(cachedReviews()).toBe(0);

    await leaveProfileIfNarrow(width);
    await openProfile(RAVI);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(mockErasure.mock.calls.at(-1)?.[0]).not.toBe(mockApiClient);
    expect(mockErasure.mock.calls.at(-1)?.slice(1)).toEqual([
      { workspaceId: WORKSPACE_ID, customerId: TEST_OTHER_CUSTOMER_ID },
      expect.objectContaining({
        expectedMemberId: ERASURE_TEST_MEMBER,
        isCurrent: expect.any(Function),
      }),
    ]);
  });

  it('a re-read that answers for another customer hides the counts and never reads for it', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    mockDetail.mockResolvedValueOnce({ ...TEST_DETAIL, customerId: TEST_OTHER_CUSTOMER_ID });
    await refetchProfile();
    expect(await screen.findByRole('alert')).toHaveTextContent(PROFILE_FAILED);
    expect(shownOrders()).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });

  it('opening another profile hides the first one’s counts at once and reads only after the new profile loads', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    await leaveProfileIfNarrow(width);
    const next = deferred<unknown>();
    mockDetail.mockReturnValueOnce(next.promise);
    await openProfile(RAVI);
    expect(shownOrders()).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);

    await act(async () =>
      next.resolve({
        ...TEST_DETAIL,
        customerId: TEST_OTHER_CUSTOMER_ID,
        displayName: 'TEST-ONLY Ravi Buyer',
      })
    );
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('keeps the read-only promise through every state: no erase action ever appears', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    mockDetail.mockRejectedValueOnce(new ApiError(500, 'server_error', 'TEST-ONLY'));
    await refetchProfile();
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: /^(erase|delete|remove)/i })).toBeNull();
  });
});
