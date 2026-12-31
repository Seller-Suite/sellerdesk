import { useInfiniteQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type {
  CustomerSegmentFilterGuard,
  CustomerSegmentReader,
  CustomerSegmentScope,
} from './types';
import {
  customerSegmentScopeKey,
  parseSegmentMembersPage,
  parseSegmentTagsPage,
  StaleSegmentRead,
} from './utils';

/** A tags read has no filter, so it is never superseded by one; the visit and abort checks still apply. */
const TAGS_ALWAYS_LATEST: CustomerSegmentFilterGuard = { generation: 0, isLatest: () => true };

/**
 * Runs one read under the live visit. Before the request and again after it, a read whose request was aborted,
 * whose visit was retired or refused, or whose filter was superseded is thrown away as stale, so it never stores or
 * shows a success. A real 401, 403 or 404 still latches the visit when it arrives late, whatever state the read is in,
 * because it proves the same authentication was refused; a retired visit ignores it by itself.
 */
async function readUnderVisit<Page>(
  visit: PrivateReadVisit,
  guard: CustomerSegmentFilterGuard,
  signal: AbortSignal,
  read: () => Promise<Page>
): Promise<Page> {
  const superseded = () => signal.aborted || !visit.isCurrent() || !guard.isLatest();
  if (superseded()) throw new StaleSegmentRead();
  let page: Page;
  try {
    page = await read();
  } catch (error) {
    if (isPrivateReadRefusal(error)) visit.refuse();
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
  visit: PrivateReadVisit
) {
  return useInfiniteQuery({
    queryKey: [...customerSegmentScopeKey(scope), 'tags'],
    enabled: !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      readUnderVisit(visit, TAGS_ALWAYS_LATEST, signal, async () =>
        parseSegmentTagsPage(
          await reader.listTags(
            scope.workspaceId,
            { ...(pageParam ? { cursor: pageParam } : {}) },
            { signal }
          )
        )
      ),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
    retry: false,
  });
}

/**
 * Loads the members of one selected tag, optionally narrowed by one explicitly submitted search, a page at a time.
 * The tag, search and filter generation are all part of the key, so a change starts a fresh list. The visit, abort
 * and filter guard are checked before and after the request, so a superseded filter reads nothing and its success is
 * discarded. A page for another tag is a plain failure, and any 401, 403 or 404 latches the whole visit, even from a
 * superseded filter.
 */
export function useSegmentMembers(
  scope: CustomerSegmentScope,
  reader: CustomerSegmentReader,
  tagId: string | null,
  search: string | null,
  visit: PrivateReadVisit,
  guard: CustomerSegmentFilterGuard
) {
  return useInfiniteQuery({
    // The monotonic filter generation is part of the key, so an old A -> B -> A filter never shares a cache entry.
    queryKey: [...customerSegmentScopeKey(scope), 'members', tagId, search, guard.generation],
    enabled: tagId !== null && !visit.refused,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const selectedTagId = tagId ?? '';
      return readUnderVisit(visit, guard, signal, async () =>
        parseSegmentMembersPage(
          await reader.searchSegment(
            scope.workspaceId,
            {
              tagId: selectedTagId,
              ...(search === null ? {} : { search }),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
            { signal }
          ),
          selectedTagId
        )
      );
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
    retry: false,
  });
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
