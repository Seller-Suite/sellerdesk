import { InboxTab } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { type PropsWithChildren } from 'react';

import { INBOX_LIST_MAX_PAGES } from '@/inbox/filters/constants';
import { useInboxConversationList, useInboxFilters } from '@/inbox/filters';
import type { InboxConversationListParams } from '@/inbox/filters';

import {
  CHANNEL_ID,
  OTHER_CHANNEL_ID,
  WORKSPACE_ID,
  answerPage,
  conversation,
  COUNTS,
  createTransport,
} from '../../utils/inboxFilterHarness';

// The list reader runs inside one Inbox visit; its cache keys sit under this prefix, as the Inbox screen builds it.
const KEY_PREFIX = ['inbox', 'user-1', WORKSPACE_ID, 1, 'conversations'] as const;

/** A visit whose current/refused state the test controls. */
function createVisit(state = { refused: false, current: true }) {
  return {
    state,
    visit: {
      get refused() {
        return state.refused;
      },
      isCurrent: () => state.current && !state.refused,
      refuse: jest.fn(() => {
        state.refused = true;
      }),
    },
  };
}

/** Builds a wrapper around one stable QueryClient, so a rerender never swaps the cache. */
function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useInboxFilters', () => {
  it('ignores a callback kept from an earlier opening of the sheet', async () => {
    const { visit } = createVisit();
    const { result } = await renderHook(() => useInboxFilters(visit));
    await act(async () => result.current.open());
    const firstSession = result.current.sheetSession!;
    const keptApply = result.current.apply;
    await act(async () => result.current.close(firstSession));
    await act(async () => result.current.open());
    const secondSession = result.current.sheetSession!;
    expect(secondSession).not.toBe(firstSession);
    await act(async () => keptApply(firstSession, { from: '2026-01-01' }));
    expect(result.current.applied).toEqual({});
    expect(result.current.generation).toBe(0);
    await act(async () => result.current.apply(secondSession, { from: '2026-01-01' }));
    expect(result.current.applied).toEqual({ from: '2026-01-01' });
    expect(result.current.generation).toBe(1);
    expect(result.current.sheetSession).toBeNull();
    expect(result.current.activeCount).toBe(1);
  });

  it('does nothing once the visit is no longer current, and hides the sheet when denied', async () => {
    const { visit, state } = createVisit();
    const { result, rerender } = await renderHook(() => useInboxFilters(visit));
    await act(async () => result.current.open());
    const session = result.current.sheetSession!;
    state.current = false;
    await act(async () => result.current.apply(session, { from: '2026-01-01' }));
    await act(async () => result.current.reset(session));
    await act(async () => result.current.close(session));
    expect(result.current.applied).toEqual({});
    expect(result.current.sheetSession).toBe(session);
    state.refused = true;
    await rerender({});
    expect(result.current.sheetSession).toBeNull();
    await act(async () => result.current.open());
    expect(result.current.sheetSession).toBeNull();
  });
});

describe('useInboxConversationList', () => {
  /** Renders the list hook around a synthetic transport with overridable parameters. */
  async function setup(overrides: Partial<InboxConversationListParams> = {}) {
    const transport = createTransport();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const { visit, state } = createVisit();
    const base = {
      client: transport.client,
      workspaceId: WORKSPACE_ID,
      keyPrefix: KEY_PREFIX,
      visit,
      ready: true,
      tab: InboxTab.ALL,
      searchGeneration: 0,
      filters: {},
      generation: 0,
    } as InboxConversationListParams;
    const hook = await renderHook(
      (props: Partial<InboxConversationListParams>) =>
        useInboxConversationList({ ...base, ...overrides, ...props }),
      { wrapper: createWrapper(queryClient), initialProps: {} }
    );
    return { transport, visit, state, queryClient, ...hook };
  }

  it('does not read until the scope is ready', async () => {
    const { transport, rerender } = await setup({ ready: false });
    expect(transport.fetchMock).not.toHaveBeenCalled();
    await rerender({ ready: true });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
  });

  it('accepts rows from the chosen channel regardless of id case', async () => {
    const { transport, result } = await setup({ filters: { channelId: CHANNEL_ID.toUpperCase() } });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    expect(transport.pending[0]!.params.channelId).toBe(CHANNEL_ID.toUpperCase());
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Asha']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
  });

  it('refuses a page holding a row from another channel', async () => {
    const { transport, result } = await setup({ filters: { channelId: CHANNEL_ID } });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () =>
      transport.pending[0]!.respond({
        items: [conversation('TEST-ONLY Wrong channel', OTHER_CHANNEL_ID)],
        cursor: null,
        counts: COUNTS,
      })
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.rows).toEqual([]);
  });

  it('merges pages without duplicates and reports the latest counts', async () => {
    const { transport, result } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () =>
      answerPage(transport.pending[0]!, ['TEST-ONLY One', 'TEST-ONLY Two'], 'abc')
    );
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Two', 'TEST-ONLY Three']));
    await waitFor(() => expect(result.current.rows).toHaveLength(3));
    expect(result.current.counts).toEqual(COUNTS);
    expect(result.current.hasNextPage).toBe(false);
  });

  it('ignores load-more, retry and refresh callbacks kept from a retired generation', async () => {
    const { transport, result, rerender } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    const kept = {
      loadMore: result.current.loadMore,
      retry: result.current.retry,
      refresh: result.current.refresh,
    };
    await rerender({ generation: 1, filters: { from: '2026-01-01' } });
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    await act(async () => {
      kept.loadMore();
      kept.retry();
      kept.refresh();
    });
    expect(transport.pending).toHaveLength(2);
  });

  it('discards rows and ignores callbacks after the visit is denied', async () => {
    const { transport, result, state, rerender } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    state.refused = true;
    await rerender({});
    expect(result.current.rows).toEqual([]);
    expect(result.current.accessLost).toBe(true);
    expect(result.current.hasData).toBe(false);
    await act(async () => {
      result.current.loadMore();
      result.current.retry();
      result.current.refresh();
    });
    expect(transport.pending).toHaveLength(1);
  });

  it('fails closed when a later page names a different member', async () => {
    const { transport, result, visit } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    await act(async () =>
      transport.pending[1]!.respond({
        items: [conversation('TEST-ONLY Other member row')],
        cursor: null,
        counts: { ...COUNTS, currentMemberId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' },
      })
    );
    await waitFor(() => expect(visit.refuse).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.accessLost).toBe(true));
    expect(result.current.rows).toEqual([]);
  });

  it('refuses the visit on a 403 from any generation', async () => {
    const { transport, visit } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () =>
      transport.pending[0]!.respond({ error: { code: 'forbidden', message: 'No.' } }, 403)
    );
    await waitFor(() => expect(visit.refuse).toHaveBeenCalledTimes(1));
  });
});

describe('useInboxConversationList reader epoch and liveness', () => {
  /** Renders the list hook around a synthetic transport with a stable cache. */
  async function setup(
    overrides: Partial<InboxConversationListParams> = {},
    options: { ignoreAbort?: boolean } = {}
  ) {
    const transport = createTransport(options);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const { visit, state } = createVisit();
    const base = {
      client: transport.client,
      workspaceId: WORKSPACE_ID,
      keyPrefix: KEY_PREFIX,
      visit,
      ready: true,
      tab: InboxTab.ALL,
      searchGeneration: 0,
      filters: {},
      generation: 0,
    } as InboxConversationListParams;
    const hook = await renderHook(
      (props: Partial<InboxConversationListParams>) =>
        useInboxConversationList({ ...base, ...overrides, ...props }),
      { wrapper: createWrapper(queryClient), initialProps: {} }
    );
    return { transport, visit, state, queryClient, ...hook };
  }

  /** Waits for the transport to hold this many requests. */
  async function requests(transport: ReturnType<typeof createTransport>, count: number) {
    await waitFor(() => expect(transport.pending).toHaveLength(count));
  }

  /** Lists the cached Inbox list queries. */
  function cached(queryClient: QueryClient) {
    return queryClient.getQueryCache().findAll({ queryKey: KEY_PREFIX });
  }

  it('ignores raw callbacks kept from before an outage after recovery, then works anew', async () => {
    const { transport, result, rerender, queryClient } = await setup();
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    const kept = { ...result.current };

    await rerender({ ready: false });
    expect(cached(queryClient).every((query) => !query.isActive())).toBe(true);
    expect(result.current.rows).toEqual([]);
    await act(async () => {
      kept.loadMore();
      kept.retry();
      kept.refresh();
    });
    expect(transport.pending).toHaveLength(1);

    await rerender({ ready: true });
    await requests(transport, 2);
    await act(async () => {
      kept.loadMore();
      kept.retry();
      kept.refresh();
    });
    expect(transport.pending).toHaveLength(2);
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Fresh'], 'def'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await requests(transport, 3);
    expect(transport.pending[2]!.params.cursor).toBe('def');
  });

  it.each([
    ['tab', [{ tab: InboxTab.NEEDS_ACTION }, { tab: InboxTab.ALL }]],
    [
      'filter',
      [
        { filters: { from: '2026-02-01' }, generation: 1 },
        { filters: {}, generation: 2 },
      ],
    ],
  ])('ignores callbacks kept across a same-value %s A, B, A change', async (_name, changes) => {
    const { transport, result, rerender, queryClient } = await setup();
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    const kept = { ...result.current };

    for (const change of changes) await rerender(change as Partial<InboxConversationListParams>);
    await requests(transport, 3);
    expect(cached(queryClient)).toHaveLength(1);
    await act(async () => {
      kept.loadMore();
      kept.retry();
      kept.refresh();
    });
    expect(transport.pending).toHaveLength(3);
    await act(async () => answerPage(transport.pending[2]!, ['TEST-ONLY Current'], 'def'));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    await act(async () => kept.loadMore());
    expect(transport.pending).toHaveLength(3);
    await act(async () => result.current.loadMore());
    await requests(transport, 4);
  });

  it('drops an old pagination answer that arrives after the view changed', async () => {
    const { transport, result, rerender } = await setup({}, { ignoreAbort: true });
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Old page one'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await requests(transport, 2);
    await rerender({ tab: InboxTab.RESOLVED });
    await requests(transport, 3);
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Old page two']));
    await act(async () => answerPage(transport.pending[2]!, ['TEST-ONLY Resolved row']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.rows[0]!.contact.displayName).toBe('TEST-ONLY Resolved row');
    expect(transport.pending).toHaveLength(3);
  });

  it('never binds the member from a late stale success', async () => {
    const { transport, result, rerender, visit } = await setup({}, { ignoreAbort: true });
    await requests(transport, 1);
    await rerender({ tab: InboxTab.UNREAD });
    await requests(transport, 2);
    const staleMember = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    await act(async () =>
      transport.pending[0]!.respond({
        items: [conversation('TEST-ONLY Stale')],
        cursor: null,
        counts: { ...COUNTS, currentMemberId: staleMember },
      })
    );
    expect(result.current.rows).toEqual([]);
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Current'], 'abc'));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(visit.refuse).not.toHaveBeenCalled();
    expect(result.current.counts?.currentMemberId).toBe(COUNTS.currentMemberId);
    await act(async () => result.current.loadMore());
    await requests(transport, 3);
    await act(async () => answerPage(transport.pending[2]!, ['TEST-ONLY Page two']));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])(
    'still latches the visit on a late %s %s from a retired read of the same visit',
    async (status, code) => {
      const { transport, result, rerender, visit } = await setup({}, { ignoreAbort: true });
      await requests(transport, 1);
      await rerender({ tab: InboxTab.UNREAD });
      await requests(transport, 2);
      await act(async () =>
        transport.pending[0]!.respond({ error: { code, message: 'No.' } }, status)
      );
      await waitFor(() => expect(visit.refuse).toHaveBeenCalledTimes(1));
      await rerender({});
      expect(result.current.accessLost).toBe(true);
      await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY After denial']));
      expect(result.current.rows).toEqual([]);
    }
  );

  it('does not latch the visit on a 404 that is not a workspace refusal', async () => {
    const { transport, result, rerender, visit } = await setup({}, { ignoreAbort: true });
    await requests(transport, 1);
    await rerender({ tab: InboxTab.UNREAD });
    await requests(transport, 2);
    await act(async () =>
      transport.pending[0]!.respond(
        { error: { code: 'conversation_not_found', message: 'No.' } },
        404
      )
    );
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Current']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(visit.refuse).not.toHaveBeenCalled();
    expect(result.current.accessLost).toBe(false);
  });

  it('sends no search term and no search read while no search is applied, even if a stray q is forced in', async () => {
    const { transport, result } = await setup({
      q: 'hello',
    } as unknown as Partial<InboxConversationListParams>);
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await requests(transport, 2);
    for (const request of transport.pending) {
      expect(request.method).toBe('GET');
      expect(request.path).toMatch(/\/inbox\/conversations$/);
      expect(request.params).not.toHaveProperty('q');
      expect(JSON.stringify(request)).not.toMatch(/hello/);
    }
  });

  it('sends an applied search only as a POST body, on every page, and never in a URL', async () => {
    const { transport, result } = await setup({ search: 'maya 919999999999', searchGeneration: 1 });
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(async () => result.current.loadMore());
    await requests(transport, 2);
    expect(transport.pending.map((request) => request.method)).toEqual(['POST', 'POST']);
    expect(transport.pending.every((request) => request.path.endsWith('/inbox/search'))).toBe(true);
    expect(transport.pending[0]!.body).toMatchObject({
      q: 'maya 919999999999',
      limit: expect.any(Number),
    });
    expect(transport.pending[0]!.body).not.toHaveProperty('cursor');
    expect(transport.pending[1]!.body).toMatchObject({ q: 'maya 919999999999', cursor: 'abc' });
    for (const request of transport.pending) {
      expect(request.url).not.toMatch(/maya|919999999999|\?|q=/);
      expect(request.params).toEqual({});
    }
  });

  it('keeps the search text out of every cache key, using a generation and a flag instead', async () => {
    const { transport, result, queryClient } = await setup({
      search: 'maya 919999999999',
      searchGeneration: 1,
    });
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys.length).toBeGreaterThan(0);
    expect(JSON.stringify(keys)).not.toMatch(/maya|919999999999/);
  });

  it('starts a new read, in a new generation, when the applied search changes, and drops the answer to the old one', async () => {
    const { transport, result, rerender } = await setup({ search: 'asha', searchGeneration: 1 });
    await requests(transport, 1);
    await rerender({ search: 'bina', searchGeneration: 2 });
    await requests(transport, 2);
    expect(transport.pending[1]!.body).toMatchObject({ q: 'bina' });
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Old']));
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY New']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    expect(result.current.rows[0]!.contact.displayName).toBe('TEST-ONLY New');
  });

  it('goes back to the plain GET list when the search is cleared', async () => {
    const { transport, rerender } = await setup({ search: 'asha', searchGeneration: 1 });
    await requests(transport, 1);
    await rerender({ search: undefined, searchGeneration: 2 });
    await requests(transport, 2);
    expect(transport.pending[1]!.method).toBe('GET');
    expect(transport.pending[1]!.params).not.toHaveProperty('q');
  });

  it('latches a late same-identity refusal answered to a search read', async () => {
    const { transport, visit } = await setup({ search: 'asha', searchGeneration: 1 });
    await requests(transport, 1);
    await act(async () =>
      transport.pending[0]!.respond({ error: { code: 'unauthorized', message: 'No.' } }, 401)
    );
    await waitFor(() => expect(visit.refuse).toHaveBeenCalledTimes(1));
  });

  it('does not start a read for a key that is no longer live', async () => {
    const { transport, result, state, queryClient } = await setup();
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One']));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));
    state.current = false;
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: KEY_PREFIX });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(transport.pending).toHaveLength(1);
  });

  it('drops a late success once its visit is no longer current', async () => {
    const { transport, result, state } = await setup({}, { ignoreAbort: true });
    await requests(transport, 1);
    state.current = false;
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Too late']));
    expect(result.current.rows).toEqual([]);
    expect(result.current.hasData).toBe(false);
  });

  it('retries a failed next page once, and only while the reader is current', async () => {
    const { transport, result } = await setup();
    await requests(transport, 1);
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY One'], 'abc'));
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    await act(async () => result.current.loadMore());
    await requests(transport, 2);
    await act(async () =>
      transport.pending[1]!.respond(
        { error: { code: 'service_unavailable', message: 'Later.' } },
        503
      )
    );
    await waitFor(() => expect(result.current.isNextPageError).toBe(true));
    expect(result.current.isError).toBe(true);
    await act(async () => result.current.retry());
    await requests(transport, 3);
    expect(transport.pending[2]!.params.cursor).toBe('abc');
    await act(async () => answerPage(transport.pending[2]!, ['TEST-ONLY Two']));
    await waitFor(() => expect(result.current.rows).toHaveLength(2));
  });

  it('cancels and purges the old key whenever the view or readiness changes', async () => {
    const { transport, rerender, queryClient } = await setup();
    await requests(transport, 1);
    expect(cached(queryClient)).toHaveLength(1);
    await rerender({ tab: InboxTab.RESOLVED });
    await requests(transport, 2);
    expect(cached(queryClient)).toHaveLength(1);
    expect(cached(queryClient)[0]!.queryKey).toContain('resolved');
    await rerender({ ready: false });
    expect(cached(queryClient).every((query) => !query.isActive())).toBe(true);
  });

  it('stops at the page cap: no more pages are offered or fetched', async () => {
    const { transport, result } = await setup();
    for (let page = 1; page <= INBOX_LIST_MAX_PAGES; page += 1) {
      await requests(transport, page);
      await act(async () =>
        answerPage(transport.pending[page - 1]!, ['TEST-ONLY Page ' + page], 'tok' + page)
      );
      if (page < INBOX_LIST_MAX_PAGES) {
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));
        await waitFor(() => expect(result.current.isFetching).toBe(false));
        await act(async () => result.current.loadMore());
      }
    }
    await waitFor(() => expect(result.current.limited).toBe(true));
    expect(result.current.hasNextPage).toBe(false);
    expect(result.current.rows).toHaveLength(INBOX_LIST_MAX_PAGES);
    await act(async () => result.current.loadMore());
    expect(transport.pending).toHaveLength(INBOX_LIST_MAX_PAGES);
  });
  /** Loads pages one by one until the reader holds this many, answering each with a cursor. */
  async function loadPages(
    transport: ReturnType<typeof createTransport>,
    result: { current: { loadMore: () => void; hasNextPage: boolean; isFetching: boolean } },
    count: number
  ) {
    for (let page = 1; page <= count; page += 1) {
      await requests(transport, page);
      await act(async () =>
        answerPage(transport.pending[page - 1]!, ['TEST-ONLY Page ' + page], 'tok' + page)
      );
      if (page < count) {
        await waitFor(() => expect(result.current.hasNextPage).toBe(true));
        await waitFor(() => expect(result.current.isFetching).toBe(false));
        await act(async () => result.current.loadMore());
      }
    }
  }

  it('does not let a load-more kept from before the last allowed page exceed the cap', async () => {
    const { transport, result } = await setup();
    await loadPages(transport, result, INBOX_LIST_MAX_PAGES - 1);
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    // This render saw 19 pages and limited=false, so its callback would still ask for page 20 and then 21.
    const kept = { ...result.current };
    expect(kept.limited).toBe(false);
    await act(async () => kept.loadMore());
    await requests(transport, INBOX_LIST_MAX_PAGES);
    await act(async () =>
      answerPage(transport.pending[INBOX_LIST_MAX_PAGES - 1]!, ['TEST-ONLY Last'], 'tok20')
    );
    await waitFor(() => expect(result.current.limited).toBe(true));

    await act(async () => {
      kept.loadMore();
      kept.loadMore();
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(transport.pending).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(transport.pending.filter((request) => request.params.cursor === 'tok20')).toHaveLength(
      0
    );
    expect(result.current.rows).toHaveLength(INBOX_LIST_MAX_PAGES);
  });

  it('does not let a retry kept from a failed twentieth page ask for a twenty-first', async () => {
    const { transport, result } = await setup();
    await loadPages(transport, result, INBOX_LIST_MAX_PAGES - 1);
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    await act(async () => result.current.loadMore());
    await requests(transport, INBOX_LIST_MAX_PAGES);
    await act(async () =>
      transport.pending[INBOX_LIST_MAX_PAGES - 1]!.respond(
        { error: { code: 'service_unavailable', message: 'Later.' } },
        503
      )
    );
    await waitFor(() => expect(result.current.isNextPageError).toBe(true));
    const kept = { ...result.current };
    expect(kept.limited).toBe(false);

    await act(async () => kept.retry());
    await requests(transport, INBOX_LIST_MAX_PAGES + 1);
    expect(transport.pending.at(-1)!.params.cursor).toBe('tok' + (INBOX_LIST_MAX_PAGES - 1));
    await act(async () =>
      answerPage(transport.pending.at(-1)!, ['TEST-ONLY Last'], 'tok' + INBOX_LIST_MAX_PAGES)
    );
    await waitFor(() => expect(result.current.limited).toBe(true));

    // The kept retry no longer sees a failed next page: it re-reads the twenty held pages, one after another,
    // and never asks for a twenty-first.
    const settled = transport.pending.length;
    await act(async () => kept.retry());
    for (let page = 1; page <= INBOX_LIST_MAX_PAGES; page += 1) {
      await requests(transport, settled + page);
      await act(async () =>
        answerPage(
          transport.pending[settled + page - 1]!,
          ['TEST-ONLY Again ' + page],
          'tok' + page
        )
      );
    }
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(transport.pending).toHaveLength(settled + INBOX_LIST_MAX_PAGES);
    expect(
      transport.pending
        .slice(settled)
        .filter((request) => request.params.cursor === 'tok' + INBOX_LIST_MAX_PAGES)
    ).toHaveLength(0);
  });
});
