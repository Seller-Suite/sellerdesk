import { listInboxConversations, type ApiClient } from '@repo/api-client';
import type { InboxConversationsPage, InboxTab } from '@repo/contracts';
import {
  onlineManager,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { refreshInboxFirstPage } from '../lifecycle/firstPage';
import {
  useInboxRefreshActive,
  useInboxRefreshCoordinator,
  useInboxRefreshTarget,
} from '../lifecycle/inboxRefreshBoundary';
import { withInboxCommandDispatchGuard, withInboxRequestSignal } from '../received/requestSignal';
import { searchInboxConversations } from '../received/api';
import { isRefusalError } from '../received/visit';

import { INBOX_LIST_MAX_PAGES, INBOX_LIST_PAGE_SIZE } from './constants';
import type { InboxFilterValue, InboxReadVisit } from './types';
import { evaluateInboxCursor, nextInboxPageParam } from './model/cursorGuard';
import { StaleInboxReadError } from './utils';

type Conversation = InboxConversationsPage['items'][number];
type ListData = InfiniteData<InboxConversationsPage, string | undefined>;

export type InboxConversationListParams = {
  client: ApiClient;
  workspaceId: string;
  /** Cache key prefix of the Inbox visit this reader belongs to (user, workspace, visit, list). */
  keyPrefix: readonly unknown[];
  visit: InboxReadVisit;
  ready: boolean;
  tab: InboxTab;
  /** The applied search term, if any. It is sent only in a POST body and never enters a cache key. */
  search?: string;
  /** Rises whenever the applied search changes; it, not the text, joins the cache key and the epoch. */
  searchGeneration: number;
  filters: InboxFilterValue;
  generation: number;
  /** The member this session was proved to be in the workspace; every read names it and an answer for another member is refused. */
  expectedMemberId?: string;
  /** Actual input generation, updated synchronously at accepted search/filter/tab events. */
  isInputCurrent?: () => boolean;
};

/** What the query cache holds for one key right now, read at the moment a callback runs. */
type LiveListState = { pageCount: number; idle: boolean; failed: boolean; failedNextPage: boolean };

/**
 * Reads the live cache entry for a list key. A retained callback must decide from this, never from the
 * values of the render that created it: the page count and fetch status may have moved since then.
 */
function readLiveListState(queryClient: QueryClient, queryKey: readonly unknown[]): LiveListState {
  const state = queryClient.getQueryState<ListData>(queryKey);
  return {
    pageCount: state?.data?.pages.length ?? 0,
    idle: state?.fetchStatus === 'idle',
    failed: state?.status === 'error',
    failedNextPage:
      state?.status === 'error' && state.fetchMeta?.fetchMore?.direction === 'forward',
  };
}

/**
 * Reads the filtered, searched and tabbed conversation list for one Inbox visit. This mounted reader keeps
 * a monotonic epoch that rises, in the same render, whenever the key prefix, filter generation, tab,
 * the applied search, any filter or readiness changes. A search term is only ever sent in a POST body, and the cache key carries a search
 * generation, never the text. The epoch is part of the query key and of every callback, so a
 * retired read can neither start, nor bind the member, nor write rows, and a callback kept from an earlier
 * epoch (including A, B, A) does nothing. A late same-identity 401, 403 or workspace 404 still latches the
 * visit. Pages are kept only while observed (gcTime 0) and never retried automatically. The page cap
 * INBOX_LIST_MAX_PAGES is enforced from the live cache when load-more or retry is dispatched.
 */
export function useInboxConversationList({
  client,
  workspaceId,
  keyPrefix,
  visit,
  ready,
  tab,
  search,
  searchGeneration,
  filters,
  generation,
  expectedMemberId,
  isInputCurrent = () => true,
}: InboxConversationListParams) {
  const queryClient = useQueryClient();
  const lifecycle = useInboxRefreshCoordinator();
  const lifecycleActive = useInboxRefreshActive();
  const instance = useId();
  const boundMember = useRef<string | undefined>(undefined);
  const { channelId, from, to } = filters;
  const prefixSignature = JSON.stringify(keyPrefix);
  const signature = JSON.stringify([
    prefixSignature,
    generation,
    searchGeneration,
    search !== undefined,
    tab,
    channelId ?? null,
    from ?? null,
    to ?? null,
    ready,
  ]);
  // Adjusting state during render makes the new epoch visible to this very render and to nothing older.
  const [reader, setReader] = useState({ signature, epoch: 0 });
  let epoch = reader.epoch;
  if (reader.signature !== signature) {
    epoch += 1;
    setReader({ signature, epoch });
  }
  const live = useRef({ mounted: false, epoch: -1 });
  useLayoutEffect(() => {
    live.current = { mounted: true, epoch };
    return () => {
      live.current = { mounted: false, epoch: -1 };
    };
  }, [epoch]);
  const queryKey = useMemo(
    () => [
      ...(JSON.parse(prefixSignature) as unknown[]),
      instance,
      epoch,
      generation,
      searchGeneration,
      search !== undefined,
      tab,
      channelId ?? null,
      from ?? null,
      to ?? null,
    ],
    [
      prefixSignature,
      instance,
      epoch,
      generation,
      searchGeneration,
      search,
      tab,
      channelId,
      from,
      to,
    ]
  );
  const readPage = async (pageParam: string | undefined, signal: AbortSignal) => {
    // Live means: still this mounted reader's epoch, ready, an open visit and an unaborted request.
    const isLive = () =>
      !signal.aborted &&
      ready &&
      isInputCurrent() &&
      (!lifecycle || (lifecycle.isActive() && onlineManager.isOnline())) &&
      live.current.mounted &&
      live.current.epoch === epoch &&
      visit.isCurrent();
    if (!isLive()) throw new StaleInboxReadError();
    try {
      // A search goes only through the POST body helper; the GET list never carries a term.
      const page = await withInboxRequestSignal(signal, visit.signal, (requestSignal) =>
        withInboxCommandDispatchGuard(requestSignal, isLive, (guardedSignal) =>
          search === undefined
            ? listInboxConversations(
                client,
                workspaceId,
                { limit: INBOX_LIST_PAGE_SIZE, cursor: pageParam, tab, channelId, from, to },
                { signal: guardedSignal, expectedMemberId, isCurrent: isLive }
              )
            : searchInboxConversations(
                client,
                workspaceId,
                {
                  q: search,
                  limit: INBOX_LIST_PAGE_SIZE,
                  cursor: pageParam,
                  tab,
                  channelId,
                  from,
                  to,
                },
                { signal: guardedSignal, expectedMemberId, isCurrent: isLive }
              )
        )
      );
      // A late success from a retired read is dropped before it can touch rows or the member binding.
      if (!isLive()) throw new StaleInboxReadError();
      // Rows must belong to the chosen channel as well as the server-verified workspace.
      if (
        channelId &&
        page.items.some((item) => item.channelId.toLowerCase() !== channelId.toLowerCase())
      )
        throw new Error('Unexpected conversation page.');
      // Every page of one visit belongs to the same server-resolved member; a change is an identity break.
      const memberId = page.counts.currentMemberId;
      if (boundMember.current && boundMember.current !== memberId) {
        visit.refuse();
        throw new Error('Unexpected conversation member.');
      }
      boundMember.current = memberId;
      return page;
    } catch (error) {
      // A late denial from the same identity still latches it, even when its read has been retired.
      if (isRefusalError(error)) visit.refuse();
      throw error;
    }
  };
  const query = useInfiniteQuery({
    queryKey,
    enabled: ready && !visit.refused && lifecycleActive,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => readPage(pageParam, signal),
    ...(lifecycle
      ? {
          staleTime: Infinity,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
          networkMode: 'always' as const,
        }
      : {}),
    // The cursor guard ends paging at the last page, at a cursor already requested (a server loop) and at the page cap.
    getNextPageParam: nextInboxPageParam,
    gcTime: 0,
    retry: false,
  });
  const accessLost = visit.refused || isRefusalError(query.error);
  useLayoutEffect(() => {
    if (!accessLost) return;
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.removeQueries({ queryKey, exact: true });
  }, [accessLost, queryClient, queryKey]);
  // Leaving this key (any epoch change, readiness loss or unmount) cancels and purges its pages.
  useLayoutEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, queryKey]
  );
  // A callback from an earlier epoch, an unmounted reader, a lost readiness or a closed visit does nothing.
  const isCurrent = () =>
    ready &&
    isInputCurrent() &&
    (!lifecycle || (lifecycle.isActive() && onlineManager.isOnline())) &&
    live.current.mounted &&
    live.current.epoch === epoch &&
    visit.isCurrent() &&
    !accessLost;
  // The lifecycle's exact key uses only page 1 and never interrupts an active load-more.
  const refreshHead = async (requestedAt?: number | null) => {
    await refreshInboxFirstPage({
      queryClient,
      queryKey,
      read: readPage,
      next: nextInboxPageParam,
      isCurrent,
      requestedAt,
    });
  };
  useInboxRefreshTarget(queryKey, {
    refresh: refreshHead,
    cancel: () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
    },
  });
  const rows = useMemo(() => {
    if (accessLost) return [];
    const byId = new Map<string, Conversation>();
    for (const page of query.data?.pages ?? []) {
      for (const row of page.items) {
        // During head-only refresh, the authoritative newest copy wins over a duplicate in a retained tail.
        if (!lifecycle || !byId.has(row.id)) byId.set(row.id, row);
      }
    }
    return [...byId.values()];
  }, [query.data, accessLost, lifecycle]);
  const pages = accessLost ? [] : (query.data?.pages ?? []);
  // Limited means the cap stopped a list that still had more: the last cursor is new but the loaded pages are at the cap.
  const limited =
    evaluateInboxCursor({
      nextCursor: pages.at(-1)?.cursor,
      requestedCursors: accessLost
        ? []
        : (query.data?.pageParams ?? []).filter(
            (param): param is string => typeof param === 'string'
          ),
      pageCount: pages.length,
    }).kind === 'capped';
  return {
    epoch,
    rows,
    counts: (lifecycle ? pages[0] : pages.at(-1))?.counts,
    isPending: query.isPending,
    isFetching: query.isFetching,
    isFetchingNextPage: query.isFetchingNextPage,
    isRefetching: query.isRefetching,
    isPaused: query.fetchStatus === 'paused',
    isSuccess: query.isSuccess && !accessLost,
    isError: query.isError && !accessLost,
    isNextPageError: query.isFetchNextPageError,
    hasData: Boolean(query.data) && !accessLost,
    hasNextPage: Boolean(query.hasNextPage) && !accessLost,
    limited,
    accessLost,
    // Asks for the next page only when the live cache is idle, healthy and still under the page cap.
    loadMore: () => {
      if (!isCurrent()) return;
      const state = readLiveListState(queryClient, queryKey);
      if (state.pageCount >= INBOX_LIST_MAX_PAGES || !state.idle || state.failed) return;
      void query.fetchNextPage();
    },
    // Retries a failed next page (under the live cap) or, otherwise, the whole list.
    retry: () => {
      if (!isCurrent()) return;
      const state = readLiveListState(queryClient, queryKey);
      if (state.failedNextPage) {
        if (state.pageCount < INBOX_LIST_MAX_PAGES && state.idle) void query.fetchNextPage();
      } else if (lifecycle) void refreshHead().catch(() => undefined);
      else void query.refetch();
    },
    refresh: () => {
      if (isCurrent()) {
        if (lifecycle) void refreshHead().catch(() => undefined);
        else void query.refetch();
      }
    },
  };
}
