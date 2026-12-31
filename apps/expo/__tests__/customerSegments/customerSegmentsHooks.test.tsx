import { ApiError } from '@repo/api-client';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useSegmentMembers, useSegmentTags } from '@/customerSegments/hooks';
import type { CustomerSegmentReader } from '@/customerSegments/types';
import { StaleSegmentRead } from '@/customerSegments/utils';

import {
  TEST_MEMBERS_PAGE,
  TEST_SEGMENT_SCOPE,
  TEST_TAG_ID,
  TEST_TAGS_PAGE,
} from '../utils/customerSegmentFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const listTags = jest.fn();
const searchSegment = jest.fn();
const reader: CustomerSegmentReader = { listTags, searchSegment };

/** A visit whose liveness and refusal the test controls; the real latch is covered by the screen tests. */
function fakeVisit() {
  const state = { current: true };
  return {
    state,
    visit: { refused: false, refuse: jest.fn(), isCurrent: () => state.current },
  };
}

/** A filter guard whose currency the test controls. */
function fakeGuard() {
  const state = { latest: true };
  return { state, guard: { generation: 1, isLatest: () => state.latest } };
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

/** Mounts a hook under a real, in-memory QueryClient and returns the client for cache inspection. */
async function mount<Result>(useHook: () => Result) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...(await renderHook(useHook, { wrapper })) };
}

/** Every cached payload as text, to prove a stale success was never stored. */
function cachedText(client: QueryClient) {
  return JSON.stringify(
    client
      .getQueryCache()
      .findAll()
      .map((query) => query.state.data ?? null)
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  listTags.mockResolvedValue(TEST_TAGS_PAGE);
  searchSegment.mockResolvedValue(TEST_MEMBERS_PAGE);
});

describe('tags read under the live visit', () => {
  it('stores and returns a success while the visit is current', async () => {
    const { visit } = fakeVisit();
    const { result } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.pages[0]).toEqual(TEST_TAGS_PAGE);
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('reads nothing when the visit was already retired before the request', async () => {
    const { visit, state } = fakeVisit();
    state.current = false;
    const { result } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(StaleSegmentRead);
    expect(listTags).not.toHaveBeenCalled();
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('discards a success that settles after the visit was retired, and never latches', async () => {
    const slow = deferRead();
    listTags.mockReturnValueOnce(slow.promise);
    const { visit, state } = fakeVisit();
    const { result, client } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
    await waitFor(() => expect(listTags).toHaveBeenCalledTimes(1));
    state.current = false;
    await act(async () => slow.resolve(TEST_TAGS_PAGE));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(StaleSegmentRead);
    expect(result.current.data).toBeUndefined();
    expect(cachedText(client)).not.toContain('TEST-ONLY VIP');
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('discards a success that settles after its request was aborted', async () => {
    const slow = deferRead();
    listTags.mockReturnValueOnce(slow.promise);
    const { visit } = fakeVisit();
    const { result, client } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
    await waitFor(() => expect(listTags).toHaveBeenCalledTimes(1));
    const signal = listTags.mock.calls[0]![2].signal as AbortSignal;
    await act(async () => {
      await client.cancelQueries();
    });
    expect(signal.aborted).toBe(true);
    await act(async () => slow.resolve(TEST_TAGS_PAGE));
    expect(result.current.data).toBeUndefined();
    expect(cachedText(client)).not.toContain('TEST-ONLY VIP');
  });

  it.each([401, 403, 404])(
    'still reports a late %s to the visit after it was retired, with no stale success',
    async (status) => {
      const slow = deferRead();
      listTags.mockReturnValueOnce(slow.promise);
      const { visit, state } = fakeVisit();
      const { result } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
      await waitFor(() => expect(listTags).toHaveBeenCalledTimes(1));
      state.current = false;
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(visit.refuse).toHaveBeenCalledTimes(1);
      expect(result.current.data).toBeUndefined();
    }
  );

  it('does not report a non-refusal failure as a refusal', async () => {
    listTags.mockRejectedValueOnce(new ApiError(500, 'server_error', 'TEST-ONLY'));
    const { visit } = fakeVisit();
    const { result } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(visit.refuse).not.toHaveBeenCalled();
  });
});

describe('members read under the live visit and filter generation', () => {
  /** Mounts the members hook for one selected tag with the controllable visit and guard. */
  async function mountMembers() {
    const { visit, state: visitState } = fakeVisit();
    const { guard, state: guardState } = fakeGuard();
    const mounted = await mount(() =>
      useSegmentMembers(TEST_SEGMENT_SCOPE, reader, TEST_TAG_ID, null, visit, guard)
    );
    return { ...mounted, visit, visitState, guardState };
  }

  it('stores and returns a success while the visit and filter are current', async () => {
    const { result, visit } = await mountMembers();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.pages[0]).toEqual(TEST_MEMBERS_PAGE);
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('reads nothing when the filter was already superseded before the request', async () => {
    const { visit } = fakeVisit();
    const { guard, state } = fakeGuard();
    state.latest = false;
    const { result } = await mount(() =>
      useSegmentMembers(TEST_SEGMENT_SCOPE, reader, TEST_TAG_ID, null, visit, guard)
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(StaleSegmentRead);
    expect(searchSegment).not.toHaveBeenCalled();
  });

  it('discards a success that settles after the filter was superseded', async () => {
    const slow = deferRead();
    searchSegment.mockReturnValueOnce(slow.promise);
    const { result, client, guardState, visit } = await mountMembers();
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
    guardState.latest = false;
    await act(async () => slow.resolve(TEST_MEMBERS_PAGE));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(cachedText(client)).not.toContain('Asha');
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('discards a success that settles after the visit was retired or the request aborted', async () => {
    const retired = deferRead();
    searchSegment.mockReturnValueOnce(retired.promise);
    const first = await mountMembers();
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
    first.visitState.current = false;
    await act(async () => retired.resolve(TEST_MEMBERS_PAGE));
    await waitFor(() => expect(first.result.current.isError).toBe(true));
    expect(cachedText(first.client)).not.toContain('Asha');

    const aborted = deferRead();
    searchSegment.mockReset();
    searchSegment.mockReturnValueOnce(aborted.promise);
    const second = await mountMembers();
    await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
    const signal = searchSegment.mock.calls[0]![2].signal as AbortSignal;
    await act(async () => {
      await second.client.cancelQueries();
    });
    expect(signal.aborted).toBe(true);
    await act(async () => aborted.resolve(TEST_MEMBERS_PAGE));
    expect(cachedText(second.client)).not.toContain('Asha');
  });

  it.each([401, 403, 404])(
    'still reports a late %s to the visit after the filter was superseded, with no stale success',
    async (status) => {
      const slow = deferRead();
      searchSegment.mockReturnValueOnce(slow.promise);
      const { result, guardState, visit } = await mountMembers();
      await waitFor(() => expect(searchSegment).toHaveBeenCalledTimes(1));
      guardState.latest = false;
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(visit.refuse).toHaveBeenCalledTimes(1);
      expect(result.current.data).toBeUndefined();
    }
  );

  it('fails a page for another tag without reporting a refusal', async () => {
    searchSegment.mockResolvedValueOnce({
      ...TEST_MEMBERS_PAGE,
      tag: { tagId: '00000000-0000-4000-8000-000000000999', name: 'TEST-ONLY Other' },
    });
    const { result, visit } = await mountMembers();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    expect(visit.refuse).not.toHaveBeenCalled();
  });
});

it('stops a repeated opaque segment cursor without dispatching another page', async () => {
  const { visit } = fakeVisit();
  listTags.mockResolvedValue({ ...TEST_TAGS_PAGE, nextCursor: 'again' });
  const { result } = await mount(() => useSegmentTags(TEST_SEGMENT_SCOPE, reader, visit));
  await waitFor(() => expect(result.current.hasNextPage).toBe(true));
  await act(async () => result.current.loadCurrent());
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
  expect(result.current.hasNextPage).toBe(false);
  await act(async () => result.current.loadCurrent());
  expect(listTags).toHaveBeenCalledTimes(2);
});
