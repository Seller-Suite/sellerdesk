import { INBOX_LIST_MAX_PAGES } from '../constants';

export type InboxCursorVerdict =
  { kind: 'next'; cursor: string } | { kind: 'end' } | { kind: 'repeated' } | { kind: 'capped' };

/**
 * Decides whether another page may be requested. The server's cursor is opaque, so only equality is checked: a cursor already used
 * (a server loop) ends paging as repeated, and the loaded page count, read from the current cache, ends it as capped.
 */
export function evaluateInboxCursor({
  nextCursor,
  requestedCursors,
  pageCount,
  maxPages = INBOX_LIST_MAX_PAGES,
}: {
  nextCursor: string | null | undefined;
  requestedCursors: readonly (string | undefined)[];
  pageCount: number;
  maxPages?: number;
}): InboxCursorVerdict {
  if (!nextCursor) return { kind: 'end' };
  if (requestedCursors.includes(nextCursor)) return { kind: 'repeated' };
  if (pageCount >= maxPages) return { kind: 'capped' };
  return { kind: 'next', cursor: nextCursor };
}

/**
 * Adapts the guard to the infinite query's `getNextPageParam(lastPage, allPages, lastPageParam, allPageParams)`: it returns the next
 * cursor, or undefined once paging must stop.
 */
export function nextInboxPageParam(
  lastPage: { cursor: string | null },
  allPages: readonly unknown[],
  _lastPageParam: string | undefined,
  allPageParams: readonly (string | undefined)[],
  maxPages = INBOX_LIST_MAX_PAGES
): string | undefined {
  const verdict = evaluateInboxCursor({
    nextCursor: lastPage.cursor,
    requestedCursors: allPageParams,
    pageCount: allPages.length,
    maxPages,
  });
  return verdict.kind === 'next' ? verdict.cursor : undefined;
}
