import { listApprovedTemplates, useApiClient } from '@repo/api-client';
import type { TemplateSelection } from '@repo/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { TEMPLATE_PAGE_SIZE, TEMPLATE_QUERY_KEY } from './constants';
import type { TemplateChooserTarget, TemplateSelectionHandler } from './types';
import { RetiredVisitError, isTemplateReadRefusal, shouldRetryLoad } from './utils';

/**
 * One refusal latch and one liveness record per authorization visit. A visit is live only while it is mounted
 * and ready, and a retirement (unmount, loss of readiness or a latched refusal) starts a new generation, so a
 * callback captured earlier can tell it is retired. Cached templates are removed when the visit unmounts.
 */
export function useTemplateAccessVisit(scopeKey: string, ready: boolean) {
  const queryClient = useQueryClient();
  const [refusal, setRefusal] = useState<unknown>(null);
  const live = useRef(false);
  const latched = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(
    () => () => queryClient.removeQueries({ queryKey: [TEMPLATE_QUERY_KEY, scopeKey] }),
    [queryClient, scopeKey]
  );
  useLayoutEffect(() => {
    if (!ready) return undefined;
    live.current = true;
    return () => {
      live.current = false;
      generation.current += 1;
    };
  }, [ready]);
  // Latch the first refusal of a live visit, retire the generation and drop everything it cached.
  const refuse = useCallback(
    (error: unknown) => {
      if (!live.current || latched.current) return;
      latched.current = true;
      generation.current += 1;
      setRefusal(error);
      queryClient.removeQueries({ queryKey: [TEMPLATE_QUERY_KEY, scopeKey] });
    },
    [queryClient, scopeKey]
  );
  // True while this visit is mounted, ready and not refused.
  const isCurrent = useCallback(() => live.current && !latched.current, []);
  // Capture the current generation; the returned check stays true only while that same generation is live.
  const begin = useCallback(() => {
    const captured = generation.current;
    return () => live.current && !latched.current && generation.current === captured;
  }, []);
  return { refusal, refuse, isCurrent, begin };
}

export type TemplateAccessVisit = ReturnType<typeof useTemplateAccessVisit>;

/**
 * Register the consumer's latest callback for one live visit and return a stable delivery function. A delivery
 * reaches only the callback registered by the current render of this visit; once the visit is retired, or the
 * chooser unmounts, delivery does nothing and reports false.
 */
export function useSelectionDelivery(
  visit: TemplateAccessVisit,
  onSelect: TemplateSelectionHandler,
  target: TemplateChooserTarget
) {
  const registered = useRef<{
    handler: TemplateSelectionHandler;
    target: TemplateChooserTarget;
  } | null>(null);
  useLayoutEffect(() => {
    registered.current = { handler: onSelect, target };
    return () => {
      registered.current = null;
    };
  }, [onSelect, target]);
  const { isCurrent } = visit;
  return useCallback(
    (selection: TemplateSelection) => {
      const current = registered.current;
      if (!current || !isCurrent()) return false;
      current.handler(selection, current.target);
      return true;
    },
    [isCurrent]
  );
}

type Scope = {
  scopeKey: string;
  workspaceId: string;
  channelId: string;
  language?: string;
  search: string;
  enabled: boolean;
  visit: TemplateAccessVisit;
};

// Page the approved templates of one channel; the key carries the whole visit scope so replies never cross scopes,
// and a real refusal reaches the visit even from a retired filter. Every dispatch, retry, page and late reply is
// checked against the live visit, and the refetch and next-page functions handed out do nothing once it is retired.
export function useApprovedTemplates({
  scopeKey,
  workspaceId,
  channelId,
  language,
  search,
  enabled,
  visit,
}: Scope) {
  const client = useApiClient();
  const { isCurrent, begin } = visit;
  const query = useInfiniteQuery({
    queryKey: [TEMPLATE_QUERY_KEY, scopeKey, language ?? null, search],
    enabled: enabled && visit.refusal === null,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const stillCurrent = begin();
      if (!stillCurrent()) throw new RetiredVisitError();
      try {
        const page = await listApprovedTemplates(
          client,
          workspaceId,
          channelId,
          { language, q: search || undefined, limit: TEMPLATE_PAGE_SIZE, cursor: pageParam },
          { signal }
        );
        if (!stillCurrent()) throw new RetiredVisitError();
        return page;
      } catch (error) {
        if (isTemplateReadRefusal(error) && stillCurrent()) visit.refuse(error);
        throw error;
      }
    },
    getNextPageParam: (page) => page.cursor ?? undefined,
    retry: (failureCount, error) => isCurrent() && shouldRetryLoad(failureCount, error),
    gcTime: 0,
  });
  const { refetch, fetchNextPage } = query;
  // Reload the list, but only while the visit is live.
  const guardedRefetch = useCallback(async () => {
    if (isCurrent()) await refetch();
  }, [isCurrent, refetch]);
  // Load the next page, but only while the visit is live.
  const guardedFetchNextPage = useCallback(async () => {
    if (isCurrent()) await fetchNextPage();
  }, [isCurrent, fetchNextPage]);
  return { query, refetch: guardedRefetch, fetchNextPage: guardedFetchNextPage };
}

// Follow a fast-changing value after it has been still for the given time.
export function useDebouncedValue(value: string, delayMs: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}
