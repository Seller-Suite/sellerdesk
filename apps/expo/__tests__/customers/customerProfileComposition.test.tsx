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
let mockRefetching: boolean;
let mockSessionId: string;
const mockList = jest.fn();
const mockDetail = jest.fn();
const mockErasure = jest.fn();
let mockAuthority: ReturnType<typeof createOrderDirectoryAuthorityFixture>;
let Root: ComponentType<PropsWithChildren>;
let restoreForeground: () => void;
let mockApiClient: ApiClient;
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockAuthority.selection,
  }),
}));
function mockSnapshot() {
  return {
    isPending: false,
    isRefetching: mockRefetching,
    error: undefined,
    data: {
      user: { id: ERASURE_TEST_USER },
      session: { id: mockSessionId, userId: ERASURE_TEST_USER },
    },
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

// Keeps the latest handler of each named button and of the list's row selection, so a test can call one
// that a native list or an old render retained after its opening or visit was retired.
const mockButtonHandlers: Record<string, () => void> = {};
const mockSelectHandlers: ((customerId: string) => void)[] = [];
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const React = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.onPress) mockButtonHandlers[props.label] = props.onPress;
      return React.createElement(actual.Button, props);
    },
  };
});
jest.mock('@/customers/customerResults', () => {
  const actual = jest.requireActual<typeof import('@/customers/customerResults')>(
    '@/customers/customerResults'
  );
  return {
    ...actual,
    CustomerResults: (props: Parameters<typeof actual.CustomerResults>[0]) => {
      mockSelectHandlers.push(props.onSelect);
      return <actual.CustomerResults {...props} />;
    },
  };
});

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const ERASE_PERMISSIONS = ['inbox.read', 'orders.read', 'customers.write', 'customers.erase'];
const ASHA = { name: 'View TEST-ONLY Asha Buyer' };
const RAVI = { name: 'View TEST-ONLY Ravi Buyer' };
const SEARCH_LABEL = 'Search customers';
const REFUSAL = 'You do not have access to customers in this workspace.';
const PROFILE_FAILED = 'Could not load this customer.';

/** A counts-only preview for synthetic customers. */
function preview(orders: number): CustomerErasureImpactResponse {
  return {
    counts: {
      orders,
      shippingSnapshots: orders,
      orderNotes: 0,
      internalNotes: 0,
      orderLineSnapshots: orders,
      paymentEntries: orders,
      paymentReferences: 0,
    },
    orderHistoryBlocksErasure: orders > 0,
    execution: 'not_supported',
    financialRetentionPolicy: 'unresolved',
  };
}

/** A promise a test settles by hand. */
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
  () => ERASURE_TEST_USER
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

/** Sets the synthetic window size, which is the only layout input the directory reads. */
async function setWidth(width: number) {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
  });
}

/** Pretends to be the web platform and records the label (or test id) of every element that takes focus. */
function trackWebFocus() {
  jest.replaceProperty(ReactNative.Platform, 'OS', 'web');
  const focusedLabels: unknown[] = [];
  jest.spyOn(ReactNative.View.prototype, 'focus' as never).mockImplementation(function (this: {
    props?: { accessibilityLabel?: string; testID?: string };
  }) {
    focusedLabels.push(this.props?.accessibilityLabel ?? this.props?.testID);
  } as never);
  return focusedLabels;
}

/** How many erasure impact answers the query cache still holds. */
function cachedReviews() {
  return client.getQueryCache().findAll({ queryKey: ['customer-privacy'] }).length;
}

/** The number of times the workspaces authorization was invalidated. */
function authorizationRefreshes(spy: jest.SpyInstance) {
  return spy.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'workspaces').length;
}

/** The order count the counts panel shows, or null when no panel is shown. */
function shownOrders() {
  return screen.queryByTestId('erasure-impact-count-orders');
}

/** Opens a customer's profile from the list. */
async function openProfile(row: { name: string } = ASHA) {
  await fireEvent.press(await screen.findByRole('button', row));
}

/** Re-reads the open profile, as a focus or reconnect refetch would. */
async function refetchProfile() {
  await act(async () => {
    void client.refetchQueries({ predicate: (query) => query.queryKey.includes('detail') });
  });
}

/** Types a term and submits it the way a keyboard search action does. */
async function submitFromKeyboard(term: string) {
  const input = screen.getByLabelText(SEARCH_LABEL);
  await fireEvent.changeText(input, term);
  await fireEvent(input, 'submitEditing', { nativeEvent: { text: term } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockReset();
  mockDetail.mockReset();
  mockErasure.mockReset();
  mockSelectHandlers.length = 0;
  for (const label of Object.keys(mockButtonHandlers)) delete mockButtonHandlers[label];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockSelectionReady = true;
  mockRefetching = false;
  mockSessionId = 'test-session';
  mockWorkspace = { id: WORKSPACE_ID, permissions: ERASE_PERMISSIONS };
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
  jest.restoreAllMocks();
  await setWidth(750);
});

describe.each([320, 390, 1280])('the composed profile at %i wide', (width) => {
  const narrow = width < 1024;

  beforeEach(async () => {
    await setWidth(width);
  });

  it('adds the counts to a settled profile without taking or moving focus, and announces nothing extra', async () => {
    const focused = trackWebFocus();
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(focused).toEqual(narrow ? ['Back to customers'] : []);
    expect(screen.getByTestId('erasure-impact-not-supported')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(erase|delete|remove)/i })).toBeNull();
    expect(screen.getByTestId('erasure-impact-review')).not.toHaveTextContent(/TEST-ONLY|0001/);
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(mockErasure.mock.calls.at(-1)?.[0]).not.toBe(mockApiClient);
    expect(mockErasure.mock.calls.at(-1)?.slice(1)).toEqual([
      { workspaceId: WORKSPACE_ID, customerId: TEST_CUSTOMER_ID },
      expect.objectContaining({
        expectedMemberId: ERASURE_TEST_MEMBER,
        isCurrent: expect.any(Function),
      }),
    ]);
  });

  it('on native the pane change is announced once and the counts add no announcement', async () => {
    const announce = jest
      .spyOn(ReactNative.AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(announce.mock.calls.map(([text]) => text)).toEqual(narrow ? ['Customer profile'] : []);
  });

  it('closing the profile returns focus to its row, leaves no counts or cache, and a new opening reads afresh', async () => {
    const focused = trackWebFocus();
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    await waitFor(() => expect(cachedReviews()).toBe(0));
    if (narrow) expect(focused[focused.length - 1]).toBe(ASHA.name);
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('keeps the submitted search and the unsubmitted draft across a profile visit and sends neither to the counts', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', ASHA);
    await submitFromKeyboard('Asha');
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect((await screen.findByLabelText(SEARCH_LABEL)).props.value).toBe('Asha');
    await fireEvent.changeText(screen.getByLabelText(SEARCH_LABEL), 'Rav');
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect((await screen.findByLabelText(SEARCH_LABEL)).props.value).toBe('Rav');
    expect(mockList.mock.calls[mockList.mock.calls.length - 1]![2]).toEqual({ search: 'Asha' });
    expect(JSON.stringify(mockErasure.mock.calls)).not.toMatch(/Asha|Rav/);
  });

  // On a narrow window the list is not mounted behind an open profile, so there is no search to submit.
  (narrow ? it.skip : it)(
    'a new search closes the open profile for good: no counts, no read, nothing cached',
    async () => {
      await render(<CustomersRoute />, { wrapper: Wrapper });
      await openProfile();
      await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
      await submitFromKeyboard('Ravi');
      await waitFor(() => expect(shownOrders()).toBeNull());
      expect(mockErasure).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cachedReviews()).toBe(0));
    }
  );

  it('shows no counts and reads nothing without exactly customers.erase, and focus behaves as before', async () => {
    mockWorkspace = { id: WORKSPACE_ID, permissions: ['inbox.read', 'orders.read'] };
    const focused = trackWebFocus();
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    expect(await screen.findByLabelText('Total orders: 2')).toBeTruthy();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(mockErasure).not.toHaveBeenCalled();
    expect(cachedReviews()).toBe(0);
    expect(focused).toEqual(narrow ? ['Back to customers'] : []);
  });

  it('hides and retires the counts on an in-flight re-read, a failed re-read and a refusal, never leaving an orphan', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));

    const reread = deferred<unknown>();
    mockDetail.mockReturnValueOnce(reread.promise);
    await refetchProfile();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    await act(async () => reread.resolve({ ...TEST_DETAIL }));
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);

    mockDetail.mockRejectedValueOnce(new ApiError(500, 'server_error', 'TEST-ONLY leaked'));
    await refetchProfile();
    expect(await screen.findByRole('alert')).toHaveTextContent(PROFILE_FAILED);
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(screen.queryByText(/leaked/)).toBeNull();
    await waitFor(() => expect(cachedReviews()).toBe(0));

    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockDetail.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(screen.queryByLabelText(SEARCH_LABEL)).toBeNull();
    await waitFor(() => expect(authorizationRefreshes(invalidate)).toBe(1));
    await waitFor(() => expect(cachedReviews()).toBe(0));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it('a refusal of the counts replaces the whole directory once, with no draft, panel or cache left', async () => {
    mockErasure.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', ASHA);
    await fireEvent.changeText(screen.getByLabelText(SEARCH_LABEL), 'Rav');
    await openProfile();
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByLabelText(SEARCH_LABEL)).toBeNull();
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(screen.queryByText(/leaked/)).toBeNull();
    await waitFor(() => expect(authorizationRefreshes(invalidate)).toBe(1));
    await waitFor(() => expect(cachedReviews()).toBe(0));
  });

  it('a profile answering for another customer is a failure with no counts and no read, then the real one works', async () => {
    mockDetail.mockResolvedValueOnce({ ...TEST_DETAIL, customerId: TEST_OTHER_CUSTOMER_ID });
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile(ASHA);
    expect(await screen.findByRole('alert')).toHaveTextContent(PROFILE_FAILED);
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(mockErasure).not.toHaveBeenCalled();
    if (narrow) await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await openProfile(RAVI);
    await waitFor(() => expect(shownOrders()).toHaveTextContent('1'));
    expect(mockErasure).toHaveBeenCalledTimes(1);
  });

  it('same identity readiness transitions retire the profile, its counts and every retained callback', async () => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    const staleBack = mockButtonHandlers['Back to customers']!;
    const staleRefresh = mockButtonHandlers['Refresh']!;
    const staleSelect = mockSelectHandlers[mockSelectHandlers.length - 1]!;
    const detailReads = mockDetail.mock.calls.length;

    for (const lose of [() => (mockSelectionReady = false), () => (mockRefetching = true)]) {
      lose();
      await rerender(<CustomersRoute />);
      expect(screen.getByRole('progressbar', { name: 'Loading customers…' })).toBeTruthy();
      expect(screen.queryByText('Erasure impact review')).toBeNull();
      expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
      await waitFor(() => expect(cachedReviews()).toBe(0));
      mockSelectionReady = true;
      mockRefetching = false;
      await rerender(<CustomersRoute />);
      expect(await screen.findByRole('button', ASHA)).toBeTruthy();
      expect(screen.queryByText('Erasure impact review')).toBeNull();
      expect(screen.getByLabelText(SEARCH_LABEL).props.value).toBe('');
    }

    await act(async () => {
      staleBack();
      staleRefresh();
      staleSelect(TEST_OTHER_CUSTOMER_ID);
    });
    expect(screen.queryByText('Erasure impact review')).toBeNull();
    expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
    expect(mockErasure).toHaveBeenCalledTimes(1);
    expect(mockDetail).toHaveBeenCalledTimes(detailReads);
    expect(authorizationRefreshes(invalidate)).toBe(0);

    await openProfile();
    await waitFor(() => expect(shownOrders()).toHaveTextContent('2'));
    expect(mockErasure).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a new session', () => (mockSessionId = 'test-session-2')],
    [
      'loss of customers.erase',
      () => (mockWorkspace = { id: WORKSPACE_ID, permissions: ['inbox.read', 'orders.read'] }),
    ],
  ])(
    '%s retires the open profile: the late counts are dropped and nothing stale is read',
    async (_label, change) => {
      const first = deferred<CustomerErasureImpactResponse>();
      mockErasure.mockImplementationOnce(() => first.promise);
      const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
      await openProfile();
      await waitFor(() => expect(mockErasure).toHaveBeenCalledTimes(1));
      const staleBack = mockButtonHandlers['Back to customers']!;
      change();
      await rerender(<CustomersRoute />);
      await screen.findByRole('button', ASHA);
      await act(async () => first.resolve(preview(9)));
      await act(async () => staleBack());
      expect(screen.queryByText('9')).toBeNull();
      expect(screen.queryByText('Erasure impact review')).toBeNull();
      expect(mockErasure).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cachedReviews()).toBe(0));
    }
  );
});
