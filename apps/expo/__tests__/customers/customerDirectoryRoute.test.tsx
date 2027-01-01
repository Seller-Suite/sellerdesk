import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';

import CustomersRoute from '@/app/(workspace)/customers';

import { TEST_CUSTOMER_ID, TEST_DETAIL, TEST_LIST_PAGE } from '../utils/customerFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);

let mockWorkspace: { id: string; permissions: string[] } | undefined;
let mockSelectionReady: boolean;
let mockUserId: string | undefined;
let mockSessionId: string | undefined;
let mockSessionUserId: string | undefined;
let mockPending: boolean;
let mockRefetching: boolean;
let mockSessionError: Error | undefined;
let mockApiClient: object = { synthetic: 1 };
const mockList = jest.fn();
const mockDetail = jest.fn();
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: mockPending,
      isRefetching: mockRefetching,
      error: mockSessionError,
      data: mockUserId
        ? { user: { id: mockUserId }, session: { id: mockSessionId, userId: mockSessionUserId } }
        : undefined,
    }),
  },
}));
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockApiClient,
  listCustomerDirectory: (...args: unknown[]) => mockList(...args),
  getCustomerDirectoryDetail: (...args: unknown[]) => mockDetail(...args),
}));

const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const REFUSAL = 'You do not have access to customers in this workspace.';
let client: QueryClient;

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockList.mockReset();
  mockDetail.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockUserId = 'test-user';
  mockSessionId = 'test-session';
  mockSessionUserId = 'test-user';
  mockPending = false;
  mockRefetching = false;
  mockSessionError = undefined;
  mockApiClient = { synthetic: 1 };
  mockSelectionReady = true;
  mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read'] };
  mockList.mockResolvedValue(TEST_LIST_PAGE);
  mockDetail.mockResolvedValue(TEST_DETAIL);
});

describe('mounted route', () => {
  it('lists customers privately for the active workspace through the typed client', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    expect(mockList).toHaveBeenCalledWith(
      mockApiClient,
      'workspace-test-1',
      {},
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('searches only on an explicit submit and opens a profile', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    mockList.mockClear();
    await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Asha');
    expect(mockList).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(1));
    expect(mockList.mock.calls[0]![2]).toEqual({ search: 'Asha' });

    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText('Total orders: 2')).toBeTruthy();
    expect(mockDetail).toHaveBeenCalledWith(
      mockApiClient,
      'workspace-test-1',
      TEST_CUSTOMER_ID,
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('waits for the session and workspace selection instead of claiming signed out', async () => {
    mockSelectionReady = false;
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    mockSelectionReady = true;
    mockUserId = undefined;
    await rerender(<CustomersRoute />);
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('asks for a workspace when none is selected', async () => {
    mockWorkspace = undefined;
    await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Sign in and select a workspace to view customers.')).toBeTruthy();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('refuses access without the visibility permission and reads nothing', async () => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
    await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe('refusal and authorization refresh', () => {
  it('shows a refusal without leaking detail and refreshes the workspace authorization once', async () => {
    mockList.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked detail'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] }));
    expect(
      invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'workspaces')
    ).toHaveLength(1);
  });

  it('replaces an already loaded list when a later search is refused in the same visit', async () => {
    await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockList.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Asha');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] }));
  });
});

describe('current authorization remount', () => {
  it('drops results when the permission is revoked and starts clean when it returns', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);

    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
    await rerender(<CustomersRoute />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();

    mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read'] };
    let release: (page: unknown) => void = () => undefined;
    mockList.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    await rerender(<CustomersRoute />);
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    release(TEST_LIST_PAGE);
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
  });

  it('resets when the permission set changes while access remains', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    await fireEvent.press(screen.getByRole('button', FIRST_ROW));
    await screen.findByLabelText('Total orders: 2');
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read', 'inbox.read'] };
    mockList.mockReturnValueOnce(new Promise(() => undefined));
    await rerender(<CustomersRoute />);
    expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
  });

  it('never shows the previous workspace or user list after a switch', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);

    mockWorkspace = { id: 'workspace-test-2', permissions: ['inbox.read'] };
    mockList.mockReturnValueOnce(new Promise(() => undefined));
    await rerender(<CustomersRoute />);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(mockList.mock.calls.at(-1)![1]).toBe('workspace-test-2');

    mockUserId = 'other-user';
    mockSessionUserId = 'other-user';
    mockSessionId = 'other-session';
    mockList.mockReturnValueOnce(new Promise(() => undefined));
    await rerender(<CustomersRoute />);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(screen.getByText('Loading customers…')).toBeTruthy();
  });
});

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((_resolve, rejectRead) => (reject = rejectRead));
  return { promise, reject };
}

describe('coherent session, client and readiness', () => {
  it.each([
    ['a pending session', () => (mockPending = true)],
    ['a refetching session', () => (mockRefetching = true)],
    ['a session error', () => (mockSessionError = new Error('TEST-ONLY'))],
    ['a session whose user and id disagree', () => (mockSessionUserId = 'other-user')],
    ['a session without an id', () => (mockSessionId = undefined)],
    ['a pending workspace selection', () => (mockSelectionReady = false)],
  ])('reads nothing and claims nothing for %s', async (_label, apply) => {
    apply();
    await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockList).not.toHaveBeenCalled();
  });

  it('unmounts the loaded directory while the session refetches, then reads afresh', async () => {
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    mockPending = true;
    await rerender(<CustomersRoute />);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(client.getQueryCache().findAll({ queryKey: ['customer-directory'] })).toHaveLength(0);

    mockPending = false;
    mockList.mockClear();
    await rerender(<CustomersRoute />);
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  it('retains a denial through a session outage and refreshes authorization once', async () => {
    const slow = deferRead();
    mockList.mockReturnValueOnce(slow.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    mockPending = true;
    await rerender(<CustomersRoute />);
    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] }));

    mockPending = false;
    mockList.mockClear();
    await rerender(<CustomersRoute />);
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(mockList).not.toHaveBeenCalled();
    expect(
      invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'workspaces')
    ).toHaveLength(1);
  });

  it('retires the visit when the session changes for the same user and ignores its late refusal', async () => {
    const slow = deferRead();
    mockList.mockReturnValueOnce(slow.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    mockSessionId = 'new-session';
    await rerender(<CustomersRoute />);
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(screen.getByRole('button', FIRST_ROW)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['workspaces'] });
  });

  it('retires the visit when the client changes: new client reads, old data and late refusal are dropped', async () => {
    const oldClient = mockApiClient;
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByLabelText('Total orders: 2');
    const slowOld = deferRead();
    mockDetail.mockReturnValueOnce(slowOld.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));

    mockApiClient = { synthetic: 2 };
    let releaseNew: (page: unknown) => void = () => undefined;
    mockList.mockReturnValueOnce(new Promise((resolve) => (releaseNew = resolve)));
    await rerender(<CustomersRoute />);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(screen.queryByLabelText('Total orders: 2')).toBeNull();
    expect(mockList.mock.calls.at(-1)![0]).toBe(mockApiClient);
    expect(mockList.mock.calls.at(-1)![0]).not.toBe(oldClient);

    await act(async () => slowOld.reject(new ApiError(404, 'not_found', 'TEST-ONLY')));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => releaseNew(TEST_LIST_PAGE));
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
  });

  it('shows the refusal for a retained denial and reads again after authorization actually changes', async () => {
    mockList.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    const { rerender } = await render(<CustomersRoute />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    mockList.mockClear();
    await rerender(<CustomersRoute />);
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(mockList).not.toHaveBeenCalled();

    mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read', 'orders.read'] };
    await rerender(<CustomersRoute />);
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
  });
});
