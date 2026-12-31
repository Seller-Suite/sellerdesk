import { InboxTab } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { useInboxConversationList } from '@/inbox/filters';
import { INBOX_LIST_MAX_PAGES } from '@/inbox/filters/constants';
import type { InboxConversationListParams } from '@/inbox/filters';

import {
  type PendingRequest,
  CHANNEL_ID,
  OTHER_CHANNEL_ID,
  WORKSPACE_ID,
  answerPage,
  createTransport,
} from '../../../utils/inboxFilterHarness';

const KEY_PREFIX = ['inbox', 'user-1', WORKSPACE_ID, 1, 'conversations'] as const;
const TERM = 'TEST-ONLY-needle-term';
const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** A visit whose current/refused state the test controls. */
function createVisit() {
  const state = { refused: false, current: true };
  const visit = {
    get refused() {
      return state.refused;
    },
    isCurrent: () => state.current && !state.refused,
    refuse: jest.fn(() => {
      state.refused = true;
    }),
  };
  return { state, visit };
}

/** Renders the real frozen list reader over a synthetic typed transport. */
async function setup(initial: Partial<InboxConversationListParams> = {}) {
  const transport = createTransport();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const { visit, state } = createVisit();
  // A denial removes its query, so every error is captured as it is set, before any removal.
  const errors: string[] = [];
  queryClient.getQueryCache().subscribe((event) => {
    const error = event.query.state.error;
    if (error instanceof Error) errors.push(`${error.name} ${error.message} ${error.stack ?? ''}`);
  });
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
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = await renderHook(
    (props: Partial<InboxConversationListParams>) =>
      useInboxConversationList({ ...base, ...initial, ...props }),
    { wrapper, initialProps: {} }
  );
  return { transport, queryClient, visit, state, errors, ...hook };
}

/** Everything a search term could leak into besides the POST body: URLs, cache keys, cached errors, logs. */
function collectLeakSurface(
  transport: ReturnType<typeof createTransport>,
  queryClient: QueryClient,
  spies: jest.SpyInstance[],
  errors: string[] = []
) {
  const cache = queryClient
    .getQueryCache()
    .getAll()
    .map((query) => [
      JSON.stringify(query.queryKey),
      query.state.error instanceof Error ? query.state.error.message : '',
      query.state.error instanceof Error ? (query.state.error.stack ?? '') : '',
    ]);
  const urls = transport.pending.map((request) => request.url);
  const logs = spies.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')));
  return JSON.stringify({ cache, urls, logs, errors });
}

describe('the frozen reader keeps the search term out of URLs, cache keys, errors and logs', () => {
  const spies: jest.SpyInstance[] = [];
  beforeEach(() => {
    for (const method of CONSOLE_METHODS)
      spies.push(jest.spyOn(console, method).mockImplementation(() => undefined));
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  it('sends the term only in the POST body, and never keeps it anywhere else, on success', async () => {
    const { transport, queryClient, result } = await setup({ search: TERM, searchGeneration: 1 });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    const request = transport.pending[0]!;
    expect(request.method).toBe('POST');
    expect(request.body?.q).toBe(TERM);
    await act(async () => answerPage(request, ['TEST-ONLY Row']));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const surface = collectLeakSurface(transport, queryClient, spies);
    expect(surface).not.toContain(TERM);
    expect(surface).not.toContain(encodeURIComponent(TERM));
    expect(transport.pending.every((pending) => !pending.url.includes('needle'))).toBe(true);
  });

  it('leaves the term out of a server failure, a malformed page and a denial', async () => {
    for (const reply of [
      (request: PendingRequest) => request.respond({ message: 'boom' }, 500),
      (request: PendingRequest) => request.respond({ items: 'not a list' }),
      (request: PendingRequest) => request.respond({ message: 'no' }, 403),
    ]) {
      const harness = await setup({ search: TERM, searchGeneration: 1 });
      await waitFor(() => expect(harness.transport.pending).toHaveLength(1));
      await act(async () => reply(harness.transport.pending[0]!));
      await waitFor(() => expect(harness.result.current.isFetching).toBe(false));
      const surface = collectLeakSurface(
        harness.transport,
        harness.queryClient,
        spies,
        harness.errors
      );
      expect(surface).not.toContain(TERM);
      expect(surface).not.toContain(encodeURIComponent(TERM));
    }
  });

  it('leaves an over-long term out of the local validation error, and sends nothing', async () => {
    const longTerm = `${TERM}-${'x'.repeat(120)}`;
    const { transport, queryClient, errors, result } = await setup({
      search: longTerm,
      searchGeneration: 1,
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(transport.pending).toHaveLength(0);
    expect(errors.length).toBeGreaterThan(0);
    expect(collectLeakSurface(transport, queryClient, spies, errors)).not.toContain('needle');
  });

  it('keeps the term out of the key even when the applied search changes', async () => {
    const { transport, queryClient, rerender } = await setup({ search: TERM, searchGeneration: 1 });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await rerender({ search: `${TERM}-2`, searchGeneration: 2 });
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    expect(transport.pending[1]!.body?.q).toBe(`${TERM}-2`);
    expect(collectLeakSurface(transport, queryClient, spies)).not.toContain('needle');
  });
});

describe('the frozen reader against a server that never stops paging', () => {
  it('stops at the first repeated cursor, long before the page cap, and deduplicates repeating rows', async () => {
    const { transport, result } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Row'], 'loop'));
    // The first answer is fully applied (its row shown, nothing in flight) before the next page is asked for.
    await waitFor(() => {
      expect(result.current.rows).toHaveLength(1);
      expect(result.current.isFetching).toBe(false);
    });
    await act(async () => result.current.loadMore());
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    expect(transport.pending[1]!.params.cursor).toBe('loop');
    // The second page repeats the cursor that was just requested: that is a server loop and it ends paging.
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Row'], 'loop'));
    // Paging has ended because of this second response, not merely because nothing is fetching.
    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(false);
      expect(result.current.isFetching).toBe(false);
    });
    expect(result.current.limited).toBe(false);
    for (let attempt = 0; attempt < 3; attempt += 1)
      await act(async () => result.current.loadMore());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(transport.pending).toHaveLength(2);
    expect(result.current.rows).toHaveLength(1);
  });

  it('stops at the page cap for a server whose cursors never repeat, and says the list is limited', async () => {
    const { transport, result } = await setup();
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Row 0'], 'c1'));
    await waitFor(() => {
      expect(result.current.rows).toHaveLength(1);
      expect(result.current.isFetching).toBe(false);
    });
    // Each page is asked for only once the previous answer is applied, with the cursor that answer returned,
    // and is answered only once that exact request has been made.
    for (let page = 1; page < INBOX_LIST_MAX_PAGES; page += 1) {
      await act(async () => result.current.loadMore());
      await waitFor(() => expect(transport.pending).toHaveLength(page + 1));
      expect(transport.pending[page]!.params.cursor).toBe(`c${page}`);
      await act(async () =>
        answerPage(transport.pending[page]!, [`TEST-ONLY Row ${page}`], `c${page + 1}`)
      );
      await waitFor(() => {
        expect(result.current.rows).toHaveLength(page + 1);
        expect(result.current.isFetching).toBe(false);
      });
    }
    // The cap, not the server, ended paging: the last cursor is new, yet the list is limited and closed together.
    await waitFor(() => {
      expect(result.current.limited).toBe(true);
      expect(result.current.hasNextPage).toBe(false);
    });
    for (let attempt = 0; attempt < 3; attempt += 1)
      await act(async () => result.current.loadMore());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(transport.pending).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(result.current.rows).toHaveLength(INBOX_LIST_MAX_PAGES);
    expect(result.current.limited).toBe(true);
    expect(result.current.hasNextPage).toBe(false);
  });
});

describe('the frozen reader across readiness loss and filter changes', () => {
  it('never revives retired rows, and a denial stays latched through both', async () => {
    const { transport, state, visit, result, rerender } = await setup({
      filters: { channelId: CHANNEL_ID },
    });
    await waitFor(() => expect(transport.pending).toHaveLength(1));
    await act(async () => answerPage(transport.pending[0]!, ['TEST-ONLY Row'], null));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));

    // Readiness lost: the rows go with the retired key and nothing is requested.
    await rerender({ ready: false });
    expect(result.current.rows).toEqual([]);
    expect(transport.pending).toHaveLength(1);

    // Readiness back: the old rows do not return, a fresh read starts and only its answer shows.
    await rerender({ ready: true });
    expect(result.current.rows).toEqual([]);
    await waitFor(() => expect(transport.pending).toHaveLength(2));
    await act(async () => answerPage(transport.pending[1]!, ['TEST-ONLY Row'], null));
    await waitFor(() => expect(result.current.rows).toHaveLength(1));

    // A filter change retires the rows too, and asks for the other channel only.
    await rerender({ filters: { channelId: OTHER_CHANNEL_ID } });
    expect(result.current.rows).toEqual([]);
    await waitFor(() => expect(transport.pending).toHaveLength(3));
    expect(transport.pending[2]!.params.channelId).toBe(OTHER_CHANNEL_ID);

    // A denial latches the visit; neither readiness nor another filter reopens it.
    await act(async () => transport.pending[2]!.respond({ message: 'no' }, 403));
    await waitFor(() => expect(result.current.accessLost).toBe(true));
    expect(visit.refuse).toHaveBeenCalled();
    expect(state.refused).toBe(true);
    expect(result.current.rows).toEqual([]);
    await rerender({ ready: false });
    await rerender({ ready: true });
    await rerender({ filters: { channelId: CHANNEL_ID, from: '2026-01-01' } });
    expect(transport.pending).toHaveLength(3);
    expect(result.current.rows).toEqual([]);
    expect(result.current.isSuccess).toBe(false);
  });
});
