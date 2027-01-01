import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';

import { CustomerSegmentsScreen } from '@/customerSegments/customerSegmentsScreen';
import type { CustomerSegmentReader, CustomerSegmentScope } from '@/customerSegments/types';

import {
  TEST_MEMBERS_PAGE,
  TEST_OTHER_TAG_ID,
  TEST_OTHER_TAG_MEMBERS_PAGE,
  TEST_SEGMENT_SCOPE,
  TEST_TAG_ID,
  TEST_TAGS_PAGE,
} from '../utils/customerSegmentFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const mockTagListRender = jest.fn();
const mockMemberListRender = jest.fn();
jest.mock('@/customerSegments/segmentTagList', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentTagList')>(
    '@/customerSegments/segmentTagList'
  );
  return {
    ...actual,
    SegmentTagList: (props: Parameters<typeof actual.SegmentTagList>[0]) => {
      mockTagListRender(props);
      return <actual.SegmentTagList {...props} />;
    },
  };
});
jest.mock('@/customerSegments/segmentMemberList', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentMemberList')>(
    '@/customerSegments/segmentMemberList'
  );
  return {
    ...actual,
    SegmentMemberList: (props: Parameters<typeof actual.SegmentMemberList>[0]) => {
      mockMemberListRender(props);
      return <actual.SegmentMemberList {...props} />;
    },
  };
});

const listTags = jest.fn();
const searchSegment = jest.fn();
const reader: CustomerSegmentReader = { listTags, searchSegment };
const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const WHOLESALE_ROW = { name: 'TEST-ONLY Wholesale 🛍️, 1,234 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the segments with the readiness and authorization-refresh callback under test. */
function segments(
  scope: CustomerSegmentScope | null,
  options: { ready?: boolean; onAccessLost?: () => void } = {}
) {
  return (
    <CustomerSegmentsScreen
      scope={scope}
      ready={options.ready ?? true}
      reader={reader}
      access={{ epoch: 0, isCurrent: () => true }}
      onAccessLost={options.onAccessLost}
    />
  );
}

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((_resolve, rejectRead) => (reject = rejectRead));
  return { promise, reject };
}

/** Presses a tag row by its accessible name. */
async function pickTag(name: { name: string }) {
  await fireEvent.press(await screen.findByRole('button', name));
}

/** The props the tag list last rendered with, which a native list would retain. */
function latestTagList() {
  return mockTagListRender.mock.calls.at(-1)![0] as {
    onSelect: (tagId: string) => void;
    onLoadMore: () => void;
    onRetry: () => void;
  };
}

/** The props the member list last rendered with, which a native list would retain. */
function latestMemberList() {
  return mockMemberListRender.mock.calls.at(-1)![0] as {
    onLoadMore: () => void;
    onRetry: () => void;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  listTags.mockResolvedValue(TEST_TAGS_PAGE);
  searchSegment.mockImplementation(async (_workspaceId: string, body: { tagId: string }) =>
    body.tagId === TEST_OTHER_TAG_ID ? TEST_OTHER_TAG_MEMBERS_PAGE : TEST_MEMBERS_PAGE
  );
});

describe('one refusal latch per visit, including retired reads', () => {
  it.each([401, 403, 404])(
    'latches when a retired member search is refused with %s after the user cleared it',
    async (status) => {
      const onAccessLost = jest.fn();
      await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
      await pickTag(VIP_ROW);
      await screen.findByText('TEST-ONLY Asha Buyer');
      const slow = deferRead();
      searchSegment.mockReturnValueOnce(slow.promise);
      await fireEvent.changeText(screen.getByLabelText('Search segment customers'), 'Asha');
      await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
      await screen.findByText('TEST-ONLY Asha Buyer');
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    }
  );

  it.each([401, 403, 404])(
    'latches when a retired tag selection is refused with %s after the user moved to another tag',
    async (status) => {
      const onAccessLost = jest.fn();
      const slow = deferRead();
      searchSegment.mockReturnValueOnce(slow.promise);
      await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
      await pickTag(VIP_ROW);
      await fireEvent.press(await screen.findByRole('button', { name: 'Back to tags' }));
      await pickTag(WHOLESALE_ROW);
      await screen.findByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' });
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', WHOLESALE_ROW)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    }
  );

  it.each([401, 403, 404])('latches when a later tag page is refused with %s', async (status) => {
    const onAccessLost = jest.fn();
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    await screen.findByRole('button', VIP_ROW);
    listTags.mockRejectedValueOnce(new ApiError(status, 'refused', 'TEST-ONLY'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal with no retry and reads nothing more once the initial tag read is refused', async () => {
    const onAccessLost = jest.fn();
    listTags.mockRejectedValueOnce(new ApiError(404, 'not_found', 'TEST-ONLY'));
    const view = await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    listTags.mockClear();
    await view.rerender(segments(TEST_SEGMENT_SCOPE, { onAccessLost }));
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(listTags).not.toHaveBeenCalled();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('does not treat a 400, a 500 or a non-ApiError lookalike as a refusal', async () => {
    for (const failure of [
      { status: 403 },
      new ApiError(400, 'bad_request', 'TEST-ONLY'),
      new ApiError(500, 'server_error', 'TEST-ONLY'),
    ]) {
      listTags.mockRejectedValueOnce(failure);
      const view = await render(segments(TEST_SEGMENT_SCOPE), { wrapper: Wrapper });
      expect(await screen.findByText('Could not load tags.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      await view.unmount();
    }
  });

  it('keeps the latch through a readiness outage and never reads again for that visit', async () => {
    const onAccessLost = jest.fn();
    const slow = deferRead();
    listTags.mockReturnValueOnce(slow.promise);
    const view = await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    expect(screen.getByText('Loading tags…')).toBeTruthy();

    await view.rerender(segments(TEST_SEGMENT_SCOPE, { ready: false, onAccessLost }));
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    expect(screen.queryByLabelText('Search segment customers')).toBeNull();

    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(onAccessLost).toHaveBeenCalledTimes(1);

    listTags.mockClear();
    await view.rerender(segments(TEST_SEGMENT_SCOPE, { ready: true, onAccessLost }));
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(listTags).not.toHaveBeenCalled();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh visit, and reads again, once the identity changes after a refusal', async () => {
    listTags.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    const view = await render(segments(TEST_SEGMENT_SCOPE), { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    await view.rerender(
      segments({ ...TEST_SEGMENT_SCOPE, permissions: ['inbox.read', 'orders.read'] })
    );
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  });

  it('ignores a retired visit whose read is refused after the workspace changed', async () => {
    const onAccessLost = jest.fn();
    const slow = deferRead();
    listTags.mockReturnValueOnce(slow.promise);
    const view = await render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    await view.rerender(
      segments({ ...TEST_SEGMENT_SCOPE, workspaceId: 'workspace-test-2' }, { onAccessLost })
    );
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onAccessLost).not.toHaveBeenCalled();
  });
});

describe('retained native callbacks', () => {
  it('does nothing from a retained callback after the identity changed and came back', async () => {
    const view = await render(segments(TEST_SEGMENT_SCOPE), { wrapper: Wrapper });
    await screen.findByRole('button', VIP_ROW);
    const retainedTags = latestTagList();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    const retainedMembers = latestMemberList();

    await view.rerender(segments({ ...TEST_SEGMENT_SCOPE, workspaceId: 'workspace-test-2' }));
    await screen.findByRole('button', VIP_ROW);
    await view.rerender(segments(TEST_SEGMENT_SCOPE));
    await screen.findByRole('button', VIP_ROW);
    listTags.mockClear();
    searchSegment.mockClear();

    await act(async () => {
      retainedTags.onSelect(TEST_OTHER_TAG_ID);
      retainedTags.onLoadMore();
      retainedTags.onRetry();
      retainedMembers.onLoadMore();
      retainedMembers.onRetry();
    });
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
    expect(screen.queryByRole('header', { name: 'TEST-ONLY VIP' })).toBeNull();
  });

  it('does nothing from a retained callback once the visit is refused', async () => {
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    await render(segments(TEST_SEGMENT_SCOPE), { wrapper: Wrapper });
    await screen.findByRole('button', VIP_ROW);
    const retained = latestTagList();
    listTags.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    listTags.mockClear();
    searchSegment.mockClear();

    await act(async () => {
      retained.onSelect(TEST_TAG_ID);
      retained.onLoadMore();
      retained.onRetry();
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(listTags).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
  });

  it('does nothing from retained callbacks after the view unmounts', async () => {
    const view = await render(segments(TEST_SEGMENT_SCOPE), { wrapper: Wrapper });
    await screen.findByRole('button', VIP_ROW);
    const retained = latestTagList();
    await view.unmount();
    listTags.mockClear();
    searchSegment.mockClear();

    await act(async () => {
      retained.onSelect(TEST_TAG_ID);
      retained.onLoadMore();
      retained.onRetry();
    });
    expect(searchSegment).not.toHaveBeenCalled();
    expect(listTags).not.toHaveBeenCalled();
  });
});

describe('readiness', () => {
  it('reads nothing while the session or workspace selection is not ready', async () => {
    await render(segments(TEST_SEGMENT_SCOPE, { ready: false }), { wrapper: Wrapper });
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('does not claim signed out, or refuse, until ready', async () => {
    const view = await render(segments(null, { ready: false }), { wrapper: Wrapper });
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    await view.rerender(segments({ ...TEST_SEGMENT_SCOPE, permissions: [] }, { ready: false }));
    expect(screen.getByText('Loading segments…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
