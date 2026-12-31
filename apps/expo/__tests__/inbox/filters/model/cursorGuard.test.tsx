import { listInboxConversations } from '@repo/api-client';
import { QueryClient, QueryClientProvider, useInfiniteQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { INBOX_LIST_MAX_PAGES } from '@/inbox/filters/constants';
import { evaluateInboxCursor, nextInboxPageParam } from '@/inbox/filters/model/cursorGuard';

import { WORKSPACE_ID, answerPage, createTransport } from '../../../utils/inboxFilterHarness';

describe('evaluateInboxCursor', () => {
  it('ends paging when the server returns no cursor', () => {
    for (const nextCursor of [null, undefined, '']) {
      expect(
        evaluateInboxCursor({ nextCursor, requestedCursors: [undefined], pageCount: 1 })
      ).toEqual({
        kind: 'end',
      });
    }
  });

  it('asks for the next page with a fresh cursor under the cap', () => {
    expect(
      evaluateInboxCursor({ nextCursor: 'c2', requestedCursors: [undefined, 'c1'], pageCount: 2 })
    ).toEqual({ kind: 'next', cursor: 'c2' });
  });

  it('stops on a cursor that was just used, or used earlier (a loop, A, B, A)', () => {
    expect(
      evaluateInboxCursor({ nextCursor: 'c1', requestedCursors: [undefined, 'c1'], pageCount: 2 })
    ).toEqual({ kind: 'repeated' });
    expect(
      evaluateInboxCursor({
        nextCursor: 'c1',
        requestedCursors: [undefined, 'c1', 'c2'],
        pageCount: 3,
      })
    ).toEqual({ kind: 'repeated' });
  });

  it('compares the opaque cursor exactly, with no case folding', () => {
    expect(
      evaluateInboxCursor({ nextCursor: 'abC', requestedCursors: [undefined, 'abc'], pageCount: 2 })
    ).toEqual({ kind: 'next', cursor: 'abC' });
  });

  it('caps from the loaded page count, and reports a repeat before the cap', () => {
    expect(
      evaluateInboxCursor({
        nextCursor: 'c20',
        requestedCursors: [undefined],
        pageCount: INBOX_LIST_MAX_PAGES,
      })
    ).toEqual({ kind: 'capped' });
    expect(
      evaluateInboxCursor({
        nextCursor: 'c20',
        requestedCursors: [undefined],
        pageCount: INBOX_LIST_MAX_PAGES - 1,
      })
    ).toEqual({ kind: 'next', cursor: 'c20' });
    expect(
      evaluateInboxCursor({
        nextCursor: 'c1',
        requestedCursors: ['c1'],
        pageCount: INBOX_LIST_MAX_PAGES,
      })
    ).toEqual({ kind: 'repeated' });
  });

  it('honours a smaller cap', () => {
    expect(
      evaluateInboxCursor({
        nextCursor: 'c3',
        requestedCursors: [undefined],
        pageCount: 2,
        maxPages: 2,
      })
    ).toEqual({ kind: 'capped' });
  });
});

describe('nextInboxPageParam', () => {
  it('returns the cursor to use, or undefined once paging must stop', () => {
    expect(nextInboxPageParam({ cursor: 'c1' }, [{}], undefined, [undefined])).toBe('c1');
    expect(nextInboxPageParam({ cursor: null }, [{}], undefined, [undefined])).toBeUndefined();
    expect(nextInboxPageParam({ cursor: 'c1' }, [{}, {}], 'c1', [undefined, 'c1'])).toBeUndefined();
    expect(
      nextInboxPageParam({ cursor: 'c9' }, [{}, {}, {}], 'c2', [undefined, 'c1', 'c2'], 3)
    ).toBeUndefined();
  });
});

describe('the guard inside a real infinite query over the typed transport', () => {
  /** Reads pages with the guard as the query's getNextPageParam. */
  async function setup(maxPages = INBOX_LIST_MAX_PAGES) {
    const transport = createTransport();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const hook = await renderHook(
      () =>
        useInfiniteQuery({
          queryKey: ['guard-test'],
          initialPageParam: undefined as string | undefined,
          queryFn: ({ pageParam }) =>
            listInboxConversations(transport.client, WORKSPACE_ID, { cursor: pageParam }),
          getNextPageParam: (lastPage, allPages, lastPageParam, allPageParams) =>
            nextInboxPageParam(lastPage, allPages, lastPageParam, allPageParams, maxPages),
        }),
      { wrapper }
    );
    return { transport, ...hook };
  }

  /** Answers the newest request and waits for it to settle. */
  async function answer(
    transport: ReturnType<typeof createTransport>,
    index: number,
    cursor: string | null
  ) {
    await waitFor(() => expect(transport.pending).toHaveLength(index + 1));
    await act(async () =>
      answerPage(transport.pending[index]!, ['TEST-ONLY Row ' + index], cursor)
    );
    await waitFor(() => expect(transport.pending).toHaveLength(index + 1));
  }

  it('stops after a server answers with the cursor it was just asked for', async () => {
    const { transport, result } = await setup();
    await answer(transport, 0, 'c1');
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => void result.current.fetchNextPage());
    await answer(transport, 1, 'c1');
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(transport.pending.map((request) => request.params.cursor)).toEqual([undefined, 'c1']);
  });

  it('stops when a cursor comes back around after a longer chain', async () => {
    const { transport, result } = await setup();
    await answer(transport, 0, 'c1');
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => void result.current.fetchNextPage());
    await answer(transport, 1, 'c2');
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => void result.current.fetchNextPage());
    await answer(transport, 2, 'c1');
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(3));
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  });

  it('stops at the cap from the pages the cache really holds', async () => {
    const { transport, result } = await setup(3);
    for (let index = 0; index < 3; index += 1) {
      await answer(transport, index, 'c' + (index + 1));
      await waitFor(() => expect(result.current.data?.pages).toHaveLength(index + 1));
      if (index < 2) {
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));
        await act(async () => void result.current.fetchNextPage());
      }
    }
    await waitFor(() => expect(result.current.hasNextPage).toBe(false));
    expect(transport.pending).toHaveLength(3);
  });
});
