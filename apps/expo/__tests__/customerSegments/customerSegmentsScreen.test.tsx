import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import { CustomerSegmentsScreen } from '@/customerSegments/customerSegmentsScreen';
import type { CustomerSegmentReader, CustomerSegmentScope } from '@/customerSegments/types';

import {
  collectRenderedText,
  TEST_EMPTY_TAG_ID,
  TEST_MEMBERS_PAGE,
  TEST_OTHER_TAG_ID,
  TEST_OTHER_TAG_MEMBERS_PAGE,
  TEST_SEGMENT_SCOPE,
  TEST_TAG_ID,
  TEST_TAGS_PAGE,
} from '../utils/customerSegmentFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const listTags = jest.fn();
const searchSegment = jest.fn();
const reader: CustomerSegmentReader = { listTags, searchSegment };
const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const WHOLESALE_ROW = { name: 'TEST-ONLY Wholesale 🛍️, 1,234 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';
let client: QueryClient;

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return client;
  });
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the segments for a scope, with the readiness and authorization-refresh callback under test. */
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

/** Renders the segments for the standard synthetic scope. */
async function renderSegments(onAccessLost?: () => void) {
  return render(segments(TEST_SEGMENT_SCOPE, { onAccessLost }), { wrapper: Wrapper });
}

/** Presses a tag row by its accessible name. */
async function pickTag(name: { name: string }) {
  await fireEvent.press(await screen.findByRole('button', name));
}

/** Types a term and submits it with the Search button. */
async function searchFor(term: string) {
  await fireEvent.changeText(screen.getByLabelText('Search segment customers'), term);
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
}

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

/** Lists every cached member read that currently holds data, for the privacy assertions. */
function cachedMemberReads() {
  return client
    .getQueryCache()
    .findAll({ queryKey: ['customer-segments'] })
    .filter((query) => query.queryKey.includes('members') && query.state.data !== undefined);
}

beforeEach(() => {
  jest.clearAllMocks();
  listTags.mockResolvedValue(TEST_TAGS_PAGE);
  searchSegment.mockImplementation(async (_workspaceId: string, body: { tagId: string }) =>
    body.tagId === TEST_OTHER_TAG_ID ? TEST_OTHER_TAG_MEMBERS_PAGE : TEST_MEMBERS_PAGE
  );
});

afterEach(async () => {
  await act(async () => {
    ReactNative.Dimensions.set({ window: { width: 750, height: 1334, scale: 1, fontScale: 1 } });
  });
});

describe('fail closed', () => {
  it('reads nothing without a session or workspace', async () => {
    await render(segments(null), { wrapper: Wrapper });
    expect(
      screen.getByText('Sign in and select a workspace to view customer segments.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(listTags).not.toHaveBeenCalled();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('reads nothing without the visibility permission', async () => {
    await render(segments({ ...TEST_SEGMENT_SCOPE, permissions: ['orders.read'] }), {
      wrapper: Wrapper,
    });
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    expect(listTags).not.toHaveBeenCalled();
  });

  it('shows a refusal with no retry, no leaked detail, and refreshes authorization once', async () => {
    const onAccessLost = jest.fn();
    listTags.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked detail'));
    await renderSegments(onAccessLost);
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    expect(screen.queryByLabelText('Search segment customers')).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });
});

describe('tag picker', () => {
  it('lists existing tags with their exact counts under accessible names', async () => {
    await renderSegments();
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.getByRole('button', WHOLESALE_ROW)).toBeTruthy();
    expect(listTags).toHaveBeenCalledWith(
      TEST_SEGMENT_SCOPE.workspaceId,
      { expectedMemberId: TEST_SEGMENT_SCOPE.memberId },
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('renders a multi-code-point tag name exactly with its count', async () => {
    listTags.mockResolvedValueOnce({
      items: [{ tagId: TEST_EMPTY_TAG_ID, name: 'TEST-ONLY 👨‍👩‍👧 Family', customerCount: 0 }],
      nextCursor: null,
    });
    await renderSegments();
    expect(
      await screen.findByRole('button', { name: 'TEST-ONLY 👨‍👩‍👧 Family, 0 customers' })
    ).toBeTruthy();
  });

  it('shows the no-tags state when the workspace has no tags', async () => {
    listTags.mockResolvedValueOnce({ items: [], nextCursor: null });
    await renderSegments();
    expect(await screen.findByText('No tags yet')).toBeTruthy();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('pages tags with the server cursor, keeps order and never repeats a tag', async () => {
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    listTags.mockResolvedValueOnce({
      items: [
        TEST_TAGS_PAGE.items[0],
        {
          tagId: '00000000-0000-4000-8000-000000000104',
          name: 'TEST-ONLY Retail',
          customerCount: 0,
        },
      ],
      nextCursor: null,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    expect(
      await screen.findByRole('button', { name: 'TEST-ONLY Retail, 0 customers' })
    ).toBeTruthy();
    expect(listTags.mock.calls.at(-1)?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      cursor: 'tags_1',
    });
    expect(screen.getAllByRole('button', VIP_ROW)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Load more tags' })).toBeNull();
  });

  it('selects a currently loaded tag while its next tag page is still loading', async () => {
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    const waiting = deferRead();
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    listTags.mockReturnValueOnce(waiting.promise);
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    await waitFor(() => expect(listTags).toHaveBeenCalledTimes(2));
    await pickTag(VIP_ROW);
    expect(await screen.findByText('TEST-ONLY Asha Buyer')).toBeOnTheScreen();
    expect(searchSegment).toHaveBeenCalledTimes(1);
    await act(async () => waiting.resolve({ items: [], nextCursor: null }));
  });

  it('selects a currently loaded tag despite a transient later tag-page failure', async () => {
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    listTags.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    expect(await screen.findByText('Could not load tags.')).toBeOnTheScreen();
    await pickTag(VIP_ROW);
    expect(await screen.findByText('TEST-ONLY Asha Buyer')).toBeOnTheScreen();
    expect(searchSegment).toHaveBeenCalledTimes(1);
  });

  it('keeps loaded tags and offers a retry when a later tag page fails transiently', async () => {
    listTags.mockResolvedValueOnce({ ...TEST_TAGS_PAGE, nextCursor: 'tags_1' });
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    listTags.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
    expect(await screen.findByText('Could not load tags.')).toBeTruthy();
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.queryByText(/TEST-ONLY detail/)).toBeNull();
    listTags.mockResolvedValueOnce({ items: [], nextCursor: null });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Could not load tags.')).toBeNull());
  });

  it('shows a retryable tags failure without leaking the transport message', async () => {
    listTags.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await renderSegments();
    expect(await screen.findByText('Could not load tags.')).toBeTruthy();
    expect(screen.queryByText(/TEST-ONLY detail/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  });
});

describe('members and exact counts', () => {
  it('shows the selected tag, the server matching count and the member list', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    expect(await screen.findByRole('header', { name: 'TEST-ONLY VIP' })).toBeTruthy();
    expect(screen.getByLabelText('Matching customers: 2')).toBeTruthy();
    expect(screen.getByText('TEST-ONLY Asha Buyer')).toBeTruthy();
    expect(screen.getByText('Phone ending 0001')).toBeTruthy();
    expect(screen.getByText('TEST-ONLY Ravi Buyer')).toBeTruthy();
    expect(searchSegment).toHaveBeenCalledWith(
      TEST_SEGMENT_SCOPE.workspaceId,
      { expectedMemberId: TEST_SEGMENT_SCOPE.memberId, tagId: TEST_TAG_ID },
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('shows the server matching count, not the number of loaded rows', async () => {
    searchSegment.mockResolvedValueOnce({
      ...TEST_MEMBERS_PAGE,
      matchingCount: 1234,
      items: [TEST_MEMBERS_PAGE.items[0]],
    });
    await renderSegments();
    await pickTag(VIP_ROW);
    expect(await screen.findByLabelText('Matching customers: 1234')).toBeTruthy();
    expect(screen.getByText('1,234 customers')).toBeTruthy();
    expect(screen.queryByText('1 customer')).toBeNull();
  });

  it('renders an emoji tag name exactly with its count', async () => {
    await renderSegments();
    await pickTag(WHOLESALE_ROW);
    expect(await screen.findByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' })).toBeTruthy();
    expect(screen.getByLabelText('Matching customers: 1234')).toBeTruthy();
  });

  it('shows the zero-customer state for a tag with no members', async () => {
    listTags.mockResolvedValueOnce({
      items: [{ tagId: TEST_EMPTY_TAG_ID, name: 'TEST-ONLY Dormant', customerCount: 0 }],
      nextCursor: null,
    });
    searchSegment.mockResolvedValueOnce({
      tag: { tagId: TEST_EMPTY_TAG_ID, name: 'TEST-ONLY Dormant' },
      matchingCount: 0,
      items: [],
      nextCursor: null,
    });
    await renderSegments();
    await pickTag({ name: 'TEST-ONLY Dormant, 0 customers' });
    expect(await screen.findByText('No customers have this tag')).toBeTruthy();
    expect(screen.getByLabelText('Matching customers: 0')).toBeTruthy();
  });

  it('pages members with the cursor, keeps order and never repeats a customer', async () => {
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, nextCursor: 'members_1' });
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockResolvedValueOnce({
      ...TEST_MEMBERS_PAGE,
      items: [
        TEST_MEMBERS_PAGE.items[1],
        {
          customerId: '00000000-0000-4000-8000-000000000003',
          displayName: 'TEST-ONLY Zoya',
          phoneLast4: null,
        },
      ],
      nextCursor: null,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByText('TEST-ONLY Zoya')).toBeTruthy();
    expect(searchSegment.mock.calls.at(-1)?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_TAG_ID,
      cursor: 'members_1',
    });
    expect(screen.getAllByText('TEST-ONLY Ravi Buyer')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Load more customers' })).toBeNull();
  });

  it('keeps loaded members and offers a retry when a later member page fails transiently', async () => {
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, nextCursor: 'members_1' });
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByText('Could not load these customers.')).toBeTruthy();
    expect(screen.getByText('TEST-ONLY Asha Buyer')).toBeTruthy();
    expect(screen.queryByText(/TEST-ONLY detail/)).toBeNull();
  });
});

describe('explicit search', () => {
  it('searches the selected tag only on an explicit submit', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockClear();
    await fireEvent.changeText(screen.getByLabelText('Search segment customers'), 'Asha');
    expect(searchSegment).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
    expect(searchSegment.mock.calls[0]?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_TAG_ID,
      search: 'Asha',
    });
  });

  it('submits from the keyboard search action', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockClear();
    await fireEvent.changeText(screen.getByLabelText('Search segment customers'), ' Ravi ');
    await fireEvent(screen.getByLabelText('Search segment customers'), 'submitEditing');
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
    expect(searchSegment.mock.calls[0]?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_TAG_ID,
      search: 'Ravi',
    });
  });

  it('rejects an invalid term locally without a request', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockClear();
    await searchFor('ab');
    expect(screen.getByText(/characters, without control characters/)).toBeTruthy();
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('shows the no-results state and returns to the full member list on Clear search', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, matchingCount: 0, items: [] });
    await searchFor('Nobody');
    expect(await screen.findByText('No matching customers')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('TEST-ONLY Asha Buyer')).toBeTruthy();
    expect(searchSegment.mock.calls.at(-1)?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_TAG_ID,
    });
  });
});

describe('tag and search changes reset the list', () => {
  it('changing the tag drops the applied search and the cursor', async () => {
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, nextCursor: 'members_1' });
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await searchFor('Asha');
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(2));
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    await pickTag(WHOLESALE_ROW);
    expect(await screen.findByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' })).toBeTruthy();
    expect(searchSegment.mock.calls.at(-1)?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_OTHER_TAG_ID,
    });
  });

  it('a new search drops the cursor of the previous search', async () => {
    searchSegment.mockResolvedValueOnce({ ...TEST_MEMBERS_PAGE, nextCursor: 'members_1' });
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    searchSegment.mockResolvedValueOnce({
      ...TEST_MEMBERS_PAGE,
      items: [TEST_MEMBERS_PAGE.items[1]],
    });
    await searchFor('Ravi');
    expect(await screen.findByText('TEST-ONLY Ravi Buyer')).toBeTruthy();
    expect(searchSegment.mock.calls.at(-1)?.[1]).toEqual({
      expectedMemberId: TEST_SEGMENT_SCOPE.memberId,
      tagId: TEST_TAG_ID,
      search: 'Ravi',
    });
  });
});

describe('stale and mismatched responses', () => {
  it('does not render a stale response after the tag changed, and aborts the old read', async () => {
    const slow = deferRead();
    searchSegment.mockReturnValueOnce(slow.promise);
    await renderSegments();
    await pickTag(VIP_ROW);
    const staleSignal = searchSegment.mock.calls[0]?.[2]?.signal as AbortSignal;
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    await pickTag(WHOLESALE_ROW);
    expect(await screen.findByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' })).toBeTruthy();
    expect(staleSignal.aborted).toBe(true);
    await act(async () => slow.resolve(TEST_MEMBERS_PAGE));
    expect(screen.queryByText('TEST-ONLY Asha Buyer')).toBeNull();
    expect(screen.queryByRole('header', { name: 'TEST-ONLY VIP' })).toBeNull();
    expect(screen.getByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' })).toBeTruthy();
  });

  it('rejects a page for another tag, shows a retryable failure and caches none of its names', async () => {
    searchSegment.mockResolvedValueOnce(TEST_OTHER_TAG_MEMBERS_PAGE);
    await renderSegments();
    await pickTag(VIP_ROW);
    expect(await screen.findByText('Could not load these customers.')).toBeTruthy();
    expect(screen.queryByText('TEST-ONLY Zoya Buyer')).toBeNull();
    expect(screen.queryByRole('header', { name: 'TEST-ONLY Wholesale 🛍️' })).toBeNull();
    expect(cachedMemberReads()).toHaveLength(0);
    searchSegment.mockResolvedValueOnce(TEST_MEMBERS_PAGE);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('TEST-ONLY Asha Buyer')).toBeTruthy();
  });
});

describe('privacy and isolation', () => {
  it('keeps no member data after going back to the tag picker', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    await waitFor(() => expect(cachedMemberReads()).toHaveLength(0));
  });

  it('uses one opaque visit partition without private login or search strings in cache keys', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    await searchFor('Asha');
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(2));
    const keys = client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key[0]).toBe('customer-segments');
      expect(typeof key[1]).toBe('number');
      expect(JSON.stringify(key)).not.toMatch(/test-user|test-session|workspace-test-1|Asha/);
    }
  });

  it('drops the old identity entirely when the workspace, user, session, revision or permissions change', async () => {
    const { rerender } = await renderSegments();
    await screen.findByRole('button', VIP_ROW);

    for (const scope of [
      { ...TEST_SEGMENT_SCOPE, workspaceId: 'workspace-test-2' },
      { ...TEST_SEGMENT_SCOPE, userId: 'other-user' },
      { ...TEST_SEGMENT_SCOPE, sessionId: 'other-session' },
      { ...TEST_SEGMENT_SCOPE, clientRevision: 1 },
      { ...TEST_SEGMENT_SCOPE, permissions: ['inbox.read', 'orders.read'] },
    ]) {
      await rerender(segments(TEST_SEGMENT_SCOPE));
      await screen.findByRole('button', VIP_ROW);
      await pickTag(VIP_ROW);
      await screen.findByRole('header', { name: 'TEST-ONLY VIP' });
      let release: (page: unknown) => void = () => undefined;
      listTags.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
      await rerender(segments(scope));
      expect(screen.queryByRole('header', { name: 'TEST-ONLY VIP' })).toBeNull();
      expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
      expect(screen.getByText('Loading tags…')).toBeTruthy();
      // Only the new identity's own read can populate the new screen.
      await act(async () => release(TEST_TAGS_PAGE));
      expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
      expect(listTags.mock.calls.at(-1)?.[0]).toBe(scope.workspaceId);
    }
  });

  it('shows the refusal, not the old tags, when the permission is revoked in the same visit', async () => {
    const { rerender } = await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    await rerender(segments({ ...TEST_SEGMENT_SCOPE, permissions: [] }));
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
  });
});

describe('read-only surface', () => {
  it('offers only navigation, search and paging controls, with no mutation or commerce wording', async () => {
    await renderSegments();
    await pickTag(VIP_ROW);
    await screen.findByText('TEST-ONLY Asha Buyer');
    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Back to tags' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeTruthy();
    expect(
      screen.queryByRole('button', {
        name: /delete|remove|edit|save|create|add|send|assign|archive|block|export|campaign/i,
      })
    ).toBeNull();
    const text = collectRenderedText(screen.toJSON()).join(' ');
    expect(text).not.toMatch(/balance|outstanding|order|export|campaign|invoice|spent|revenue/i);
  });
});

describe('responsive layout', () => {
  it('shows only the tag picker on a narrow screen, then the members with a way back', async () => {
    await renderSegments();
    await screen.findByRole('button', VIP_ROW);
    expect(screen.queryByText('Choose a tag to see the customers who carry it.')).toBeNull();
    await pickTag(VIP_ROW);
    expect(await screen.findByLabelText('Matching customers: 2')).toBeTruthy();
    expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to tags' }));
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  });

  it('keeps the tags beside the members on a wide screen and prompts for a choice first', async () => {
    ReactNative.Dimensions.set({
      window: { width: 1280, height: 800, scale: 1, fontScale: 1 },
    });
    await renderSegments();
    expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.getByText('Choose a tag to see the customers who carry it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to tags' })).toBeNull();
    await pickTag(VIP_ROW);
    expect(await screen.findByLabelText('Matching customers: 2')).toBeTruthy();
    expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
    expect(screen.getByRole('button', WHOLESALE_ROW)).toBeTruthy();
  });
});

it('announces an incomplete set only when a repeated cursor prevents further paging', async () => {
  listTags.mockResolvedValue({ ...TEST_TAGS_PAGE, nextCursor: 'same_cursor' });
  await renderSegments();
  await screen.findByRole('button', VIP_ROW);
  expect(screen.queryByText('Showing a limited set; more matching results may exist.')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Load more tags' }));
  expect(
    await screen.findByText('Showing a limited set; more matching results may exist.')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Load more tags' })).toBeNull();
  expect(listTags).toHaveBeenCalledTimes(2);
});
