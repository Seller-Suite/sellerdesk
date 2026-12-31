import { ApiError, type CustomerSegmentClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';

import { CustomerSegmentsRoute } from '@/customerSegments/customerSegmentsRoute';

import { TEST_MEMBERS_PAGE, TEST_TAG_ID, TEST_TAGS_PAGE } from '../utils/customerSegmentFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

let mockWorkspace: { id: string; permissions: string[] } | undefined;
let mockSelectionReady: boolean;
let mockUserId: string | undefined;
let mockSessionId: string | undefined;
let mockSessionUserId: string | undefined;
let mockPending: boolean;
let mockRefetching: boolean;
let mockSessionError: Error | undefined;
const mockActorApi = {};
const mockCapability = jest.fn();
const verifiedOnline = { read: () => true, subscribe: () => () => undefined };
const mockTags = jest.fn();
const mockSearch = jest.fn();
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
  useApiClient: () => mockActorApi,
  getWorkspaceWriteCapabilities: (...args: unknown[]) => mockCapability(...args),
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  listCustomerSegmentTags: (...args: unknown[]) => mockTags(...args),
  searchCustomerSegment: (...args: unknown[]) => mockSearch(...args),
}));

const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';
let client: QueryClient;

/** A synthetic transport; the reader is mocked, so this function must never be called by the route. */
function makeSegmentClient(label: string): CustomerSegmentClient {
  return {
    baseUrl: `https://${label}.invalid`,
    fetch: async () => {
      throw new Error('TEST-ONLY: the segment reads are mocked, so the transport is never called.');
    },
  };
}

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((_resolve, rejectRead) => (reject = rejectRead));
  return { promise, reject };
}

let segmentClient: CustomerSegmentClient;

beforeEach(() => {
  jest.clearAllMocks();
  mockTags.mockReset();
  mockCapability.mockReset();
  mockSearch.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockUserId = 'test-user';
  mockSessionId = 'test-session';
  mockSessionUserId = 'test-user';
  mockPending = false;
  mockRefetching = false;
  mockSessionError = undefined;
  segmentClient = makeSegmentClient('synthetic-1');
  mockSelectionReady = true;
  mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read'] };
  mockCapability.mockImplementation(async (_api: unknown, workspaceId: string) => ({
    workspaceId,
    memberId: '00000000-0000-4000-8000-000000000900',
    permissions: mockWorkspace?.permissions ?? [],
    currency: 'INR',
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  }));
  mockTags.mockResolvedValue(TEST_TAGS_PAGE);
  mockSearch.mockResolvedValue(TEST_MEMBERS_PAGE);
});

describe('mounted route', () => {
  it('lists existing tags for the active workspace through the transport it was given', async () => {
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    expect(mockTags).toHaveBeenCalledWith(
      segmentClient,
      'workspace-test-1',
      { expectedMemberId: '00000000-0000-4000-8000-000000000900' },
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('passes the tag id, the explicit search and the cursor only in the request body', async () => {
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    await fireEvent.press(await screen.findByRole('button', VIP_ROW));
    await screen.findByLabelText('Matching customers: 2');
    await fireEvent.changeText(screen.getByLabelText('Search segment customers'), 'Asha');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2));
    expect(mockSearch.mock.calls[0]).toEqual([
      segmentClient,
      'workspace-test-1',
      { expectedMemberId: '00000000-0000-4000-8000-000000000900', tagId: TEST_TAG_ID },
      expect.objectContaining({ signal: expect.anything() }),
    ]);
    expect(mockSearch.mock.calls[1]?.[0]).toBe(segmentClient);
    expect(mockSearch.mock.calls[1]?.[1]).toBe('workspace-test-1');
    expect(mockSearch.mock.calls[1]?.[2]).toEqual({
      expectedMemberId: '00000000-0000-4000-8000-000000000900',
      tagId: TEST_TAG_ID,
      search: 'Asha',
    });
  });

  it('waits for the session and workspace selection instead of claiming signed out', async () => {
    mockSelectionReady = false;
    const { rerender } = await render(
      <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
      {
        wrapper: Wrapper,
      }
    );
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    mockSelectionReady = true;
    mockUserId = undefined;
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    expect(mockTags).not.toHaveBeenCalled();
  });

  it('asks for a workspace when none is selected', async () => {
    mockWorkspace = undefined;
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    expect(
      screen.getByText('Sign in and select a workspace to view customer segments.')
    ).toBeTruthy();
    expect(mockTags).not.toHaveBeenCalled();
  });

  it('refuses access without the visibility permission and reads nothing', async () => {
    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByLabelText('Search segment customers')).toBeNull();
    expect(mockTags).not.toHaveBeenCalled();
    expect(mockSearch).not.toHaveBeenCalled();
  });
});

describe('refusal and authorization refresh', () => {
  it('shows a refusal without leaking detail and refreshes the workspace authorization once', async () => {
    mockTags.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked detail'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['workspaces', 'test-user'],
        exact: true,
      })
    );
    expect(
      invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'workspaces')
    ).toHaveLength(1);
  });

  it('closes and purges a live missing-tag search opening, then explicitly reacquires proof and tags', async () => {
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    await fireEvent.press(await screen.findByRole('button', VIP_ROW));
    await screen.findByText('TEST-ONLY Asha Buyer');
    mockSearch.mockRejectedValueOnce(new ApiError(404, 'not_found', 'TEST-ONLY'));
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await fireEvent.changeText(screen.getByLabelText('Search segment customers'), 'Asha');
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/This tag is no longer available/);
    expect(screen.queryByText('TEST-ONLY Asha Buyer')).toBeNull();
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
    expect(client.getQueryCache().findAll({ queryKey: ['customer-segments'] })).toEqual([]);
    expect(mockCapability).toHaveBeenCalledTimes(1);
    expect(mockTags).toHaveBeenCalledTimes(1);
    const before = mockSearch.mock.calls.length;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', VIP_ROW)).toBeOnTheScreen();
    expect(mockCapability).toHaveBeenCalledTimes(2);
    expect(mockTags).toHaveBeenCalledTimes(2);
    expect(mockSearch).toHaveBeenCalledTimes(before);
  });

  it.each(['workspace_not_found', 'unknown_error'])(
    'latches a current ambiguous or authorization 404 (%s) for the shared identity',
    async (code) => {
      await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
        wrapper: Wrapper,
      });
      mockSearch.mockRejectedValueOnce(new ApiError(404, code, 'TEST-ONLY'));
      await fireEvent.press(await screen.findByRole('button', VIP_ROW));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(mockCapability).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['unknown_error', 'not_found'])(
    'latches a late retired 404 (%s), including a sanitized refusal, across the same-auth gap',
    async (code) => {
      const slow = deferRead();
      mockSearch.mockReturnValueOnce(slow.promise);
      const view = await render(
        <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
        {
          wrapper: Wrapper,
        }
      );
      await fireEvent.press(await screen.findByRole('button', VIP_ROW));
      await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(1));
      mockPending = true;
      await view.rerender(
        <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />
      );
      await act(async () => slow.reject(new ApiError(404, code, 'Request failed')));
      mockPending = false;
      await view.rerender(
        <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />
      );
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(mockTags).toHaveBeenCalledTimes(1);
      expect(mockSearch).toHaveBeenCalledTimes(1);
    }
  );
});

describe('current authorization and identity', () => {
  it('drops results when the permission is revoked and starts clean when it returns', async () => {
    const { rerender } = await render(
      <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
      {
        wrapper: Wrapper,
      }
    );
    await screen.findByRole('button', VIP_ROW);

    mockWorkspace = { id: 'workspace-test-1', permissions: ['orders.read'] };
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();

    mockWorkspace = { id: 'workspace-test-1', permissions: ['inbox.read'] };
    let release: (page: unknown) => void = () => undefined;
    mockTags.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(await screen.findByText('Loading tags…')).toBeTruthy();
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    release(TEST_TAGS_PAGE);
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  });

  it('never shows the previous workspace or user tags after a switch', async () => {
    const { rerender } = await render(
      <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
      {
        wrapper: Wrapper,
      }
    );
    await screen.findByRole('button', VIP_ROW);

    mockWorkspace = { id: 'workspace-test-2', permissions: ['inbox.read'] };
    mockTags.mockReturnValueOnce(new Promise(() => undefined));
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    await waitFor(() => expect(mockTags.mock.calls.at(-1)?.[1]).toBe('workspace-test-2'));

    mockUserId = 'other-user';
    mockSessionUserId = 'other-user';
    mockSessionId = 'other-session';
    mockTags.mockReturnValueOnce(new Promise(() => undefined));
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(await screen.findByText('Loading tags…')).toBeTruthy();
  });

  it.each([
    ['a pending session', () => (mockPending = true)],
    ['a refetching session', () => (mockRefetching = true)],
    ['a session error', () => (mockSessionError = new Error('TEST-ONLY'))],
    ['a session whose user and id disagree', () => (mockSessionUserId = 'other-user')],
    ['a session without an id', () => (mockSessionId = undefined)],
    ['a pending workspace selection', () => (mockSelectionReady = false)],
  ])('reads nothing and claims nothing for %s', async (_label, apply) => {
    apply();
    await render(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mockTags).not.toHaveBeenCalled();
  });

  it('retires the visit when the session changes for the same user and ignores its late refusal', async () => {
    const slow = deferRead();
    mockTags.mockReturnValueOnce(slow.promise);
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { rerender } = await render(
      <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
      {
        wrapper: Wrapper,
      }
    );
    await waitFor(() => expect(mockTags).toHaveBeenCalledTimes(1));
    mockSessionId = 'new-session';
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(invalidate).not.toHaveBeenCalledWith({
      queryKey: ['workspaces', 'test-user'],
      exact: true,
    });
  });

  it('retires the visit when the transport changes: new transport reads, old data and late refusal are dropped', async () => {
    const oldClient = segmentClient;
    const { rerender } = await render(
      <CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />,
      {
        wrapper: Wrapper,
      }
    );
    await fireEvent.press(await screen.findByRole('button', VIP_ROW));
    await screen.findByLabelText('Matching customers: 2');
    const slowOld = deferRead();
    mockSearch.mockReturnValueOnce(slowOld.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    await fireEvent.press(await screen.findByRole('button', VIP_ROW));

    await waitFor(() => expect(mockSearch).toHaveBeenCalledTimes(2));
    segmentClient = makeSegmentClient('synthetic-2');
    let releaseNew: (page: unknown) => void = () => undefined;
    mockTags.mockReturnValueOnce(new Promise((resolve) => (releaseNew = resolve)));
    await rerender(<CustomerSegmentsRoute client={segmentClient} onlineProof={verifiedOnline} />);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(screen.queryByLabelText('Matching customers: 2')).toBeNull();
    await waitFor(() => expect(mockTags.mock.calls.at(-1)?.[0]).toBe(segmentClient));
    expect(mockTags.mock.calls.at(-1)?.[0]).not.toBe(oldClient);

    await act(async () => slowOld.reject(new ApiError(404, 'not_found', 'TEST-ONLY')));
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => releaseNew(TEST_TAGS_PAGE));
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  });
});
