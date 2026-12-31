import { ApiError } from '@repo/api-client';
import { API_ERROR_CODES } from '@repo/contracts';
import {
  onlineManager,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import { nextSegmentVisitId } from './access';
import { CUSTOMER_SEGMENT_MAX_PAGES, CUSTOMER_SEGMENT_QUERY_KEY } from './constants';
import type {
  CustomerSegmentFilterGuard,
  CustomerSegmentReader,
  CustomerSegmentScope,
} from './types';
import { parseSegmentMembersPage, parseSegmentTagsPage, StaleSegmentRead } from './utils';

/** The mounted reader has a unique opaque partition; test-only readers can omit it and receive one locally. */
export type SegmentReadVisit = PrivateReadVisit & { id?: number; refuseOpening?: () => void };

/** Stops at the server end, a repeated cursor, or the bounded page limit. Never guesses an opaque cursor. */
export function nextSegmentPage(
  page: { nextCursor: string | null },
  pages: readonly unknown[],
  _last: string | undefined,
  requested: readonly (string | undefined)[]
) {
  return page.nextCursor &&
    pages.length < CUSTOMER_SEGMENT_MAX_PAGES &&
    !requested.includes(page.nextCursor)
    ? page.nextCursor
    : undefined;
}

/** Reads the exact current cache to prevent same-tick load-more duplicates and retired callback replays. */
function canLoadNext<Page extends { nextCursor: string | null }>(
  state: { data?: InfiniteData<Page, string | undefined>; fetchStatus: string } | undefined
) {
  const data = state?.data;
  const page = data?.pages.at(-1);
  return Boolean(
    state?.fetchStatus === 'idle' &&
    data &&
    page &&
    nextSegmentPage(page, data.pages, data.pageParams.at(-1), data.pageParams)
  );
}

/** A tags read has no filter, so it is never superseded by one; the visit and abort checks still apply. */
const TAGS_ALWAYS_LATEST: CustomerSegmentFilterGuard = { generation: 0, isLatest: () => true };

/**
 * Runs one read under the live visit. Before the request and again after it, a read whose request was aborted,
 * whose visit was retired or refused, or whose filter was superseded is thrown away as stale, so it never stores or
 * shows a success. A real late 401, 403 or 404 always latches shared authorization. Only an explicitly typed current
 * segment-search missing tag closes its opening instead; ambiguous or retired errors remain conservative.
 */
async function readUnderVisit<Page>(
  visit: SegmentReadVisit,
  guard: CustomerSegmentFilterGuard,
  signal: AbortSignal,
  read: () => Promise<Page>,
  allowMissingTag = false
): Promise<Page> {
  const superseded = () =>
    signal.aborted || !onlineManager.isOnline() || !visit.isCurrent() || !guard.isLatest();
  if (superseded()) throw new StaleSegmentRead();
  let page: Page;
  try {
    page = await read();
  } catch (error) {
    if (isPrivateReadRefusal(error)) {
      // Only the live, explicitly typed missing-tag SEARCH response is opening-local.
      // A retired or sanitized/ambiguous 404 still closes the shared authenticated identity.
      if (
        allowMissingTag &&
        !superseded() &&
        error instanceof ApiError &&
        error.status === 404 &&
        error.code === API_ERROR_CODES.NOT_FOUND &&
        visit.refuseOpening
      ) {
        visit.refuseOpening();
      } else {
        visit.refuse();
      }
    }
    throw error;
  }
  if (superseded()) throw new StaleSegmentRead();
  return page;
}

/**
 * Loads the workspace's existing tags a page at a time. Keys isolate user, session, client, workspace and permission
 * set in memory only (gcTime 0, no retry); a cursor never enters a URL. A 401, 403 or 404 latches the whole visit,
 * and a read that was aborted or outlived its visit is discarded before and after the request.
 */
export function useSegmentTags(
  scope: CustomerSegmentScope,
  reader: CustomerSegmentReader,
  visit: SegmentReadVisit
) {
  const [localId] = useState(nextSegmentVisitId);
  const partition = visit.id ?? localId;
  const queryKey = useMemo(
    () => [CUSTOMER_SEGMENT_QUERY_KEY, partition, 'tags'] as const,
    [partition]
  );
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey,
    enabled: !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      readUnderVisit(visit, TAGS_ALWAYS_LATEST, signal, async () =>
        parseSegmentTagsPage(
          await reader.listTags(
            scope.workspaceId,
            { expectedMemberId: scope.memberId, ...(pageParam ? { cursor: pageParam } : {}) },
            { signal }
          )
        )
      ),
    getNextPageParam: nextSegmentPage,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useLayoutEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, queryKey]
  );
  // A positive remaining cursor that the guard stopped is explicitly incomplete, not a fabricated count.
  const limited = Boolean(
    query.data?.pages.at(-1)?.nextCursor && !query.hasNextPage && !query.isError
  );
  return {
    ...query,
    queryKey,
    limited,
    loadCurrent: () => {
      if (
        visit.isCurrent() &&
        onlineManager.isOnline() &&
        canLoadNext(
          queryClient.getQueryState<
            InfiniteData<Awaited<ReturnType<CustomerSegmentReader['listTags']>>, string | undefined>
          >(queryKey)
        )
      )
        void query.fetchNextPage({ cancelRefetch: false });
    },
    retryCurrent: () => {
      if (
        visit.isCurrent() &&
        onlineManager.isOnline() &&
        queryClient.getQueryState(queryKey)?.fetchStatus === 'idle'
      )
        void query.refetch({ cancelRefetch: false });
    },
  };
}

/**
 * Loads the members of one selected tag, optionally narrowed by one explicitly submitted search, a page at a time.
 * The tag, search and filter generation are all part of the key, so a change starts a fresh list. The visit, abort
 * and filter guard are checked before and after the request, so a superseded filter reads nothing and its success is
 * discarded. A page for another tag is a plain failure. Only a live explicit missing-tag response closes the opening;
 * a late or ambiguous refusal always closes the shared authorization identity.
 */
export function useSegmentMembers(
  scope: CustomerSegmentScope,
  reader: CustomerSegmentReader,
  tagId: string | null,
  search: string | null,
  visit: SegmentReadVisit,
  guard: CustomerSegmentFilterGuard
) {
  const [localId] = useState(nextSegmentVisitId);
  // Neither the tag nor the typed search belongs in a cache key; generation changes on every committed filter.
  const partition = visit.id ?? localId;
  const generation = guard.generation;
  const queryKey = useMemo(
    () => [CUSTOMER_SEGMENT_QUERY_KEY, partition, 'members', generation] as const,
    [partition, generation]
  );
  const queryClient = useQueryClient();
  const query = useInfiniteQuery({
    queryKey,
    enabled: tagId !== null && !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const selectedTagId = tagId ?? '';
      return readUnderVisit(
        visit,
        guard,
        signal,
        async () =>
          parseSegmentMembersPage(
            await reader.searchSegment(
              scope.workspaceId,
              {
                expectedMemberId: scope.memberId,
                tagId: selectedTagId,
                ...(search === null ? {} : { search }),
                ...(pageParam ? { cursor: pageParam } : {}),
              },
              { signal }
            ),
            selectedTagId
          ),
        true
      );
    },
    getNextPageParam: nextSegmentPage,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useLayoutEffect(
    () => () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    },
    [queryClient, queryKey]
  );
  // A positive remaining cursor that the guard stopped is explicitly incomplete, not a fabricated count.
  const limited = Boolean(
    query.data?.pages.at(-1)?.nextCursor && !query.hasNextPage && !query.isError
  );
  return {
    ...query,
    queryKey,
    limited,
    loadCurrent: () => {
      if (
        visit.isCurrent() &&
        guard.isLatest() &&
        onlineManager.isOnline() &&
        canLoadNext(
          queryClient.getQueryState<
            InfiniteData<
              Awaited<ReturnType<CustomerSegmentReader['searchSegment']>>,
              string | undefined
            >
          >(queryKey)
        )
      )
        void query.fetchNextPage({ cancelRefetch: false });
    },
    retryCurrent: () => {
      if (
        visit.isCurrent() &&
        guard.isLatest() &&
        onlineManager.isOnline() &&
        queryClient.getQueryState(queryKey)?.fetchStatus === 'idle'
      )
        void query.refetch({ cancelRefetch: false });
    },
  };
}

/**
 * Returns a check that is true only for the latest committed render of a mounted, still-authorized visit, so a
 * callback a native list retained from an earlier render, a retired visit or a refused visit does nothing.
 */
export function useCurrentRenderCheck(visit: PrivateReadVisit, accessLost: boolean) {
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};
  useLayoutEffect(() => {
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  return () => visit.isCurrent() && !accessLost && registration.current === renderToken;
}
