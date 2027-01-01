import { withInboxRequestSignal } from '../received/requestSignal';
import { listInboxChannelRoster, type ApiClient } from '@repo/api-client';
import { INBOX_CHANNEL_ROSTER_MAX_PAGES, type InboxChannelRosterItem } from '@repo/contracts';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { InboxReadVisit } from '../filters/types';
import { StaleInboxReadError } from '../filters/utils';
import {
  useInboxRefreshActive,
  useInboxRefreshCoordinator,
  useInboxRefreshTarget,
} from '../lifecycle/inboxRefreshBoundary';
import { isRefusalError } from '../received/visit';

import type {
  InboxChannelRosterRead,
  InboxChannelRosterStatus,
  InboxChannelRosterView,
} from './types';

export type InboxChannelRosterParams = {
  client: ApiClient;
  workspaceId: string;
  expectedMemberId?: string;
  /** Cache key prefix of the Inbox visit this reader belongs to (user, workspace, visit, channels). */
  keyPrefix: readonly unknown[];
  visit: InboxReadVisit;
  ready: boolean;
};

/**
 * Reads the workspace's channel roster for the filter selector, inside one Inbox visit. It keeps a monotonic epoch that rises in
 * the same render whenever the key prefix, workspace or readiness changes; the epoch is in the query key and in every check, so a
 * retired read can neither write nor be shown. It follows the server's cursor for at most INBOX_CHANNEL_ROSTER_MAX_PAGES pages,
 * checks after every page that the read is still current and unaborted, and fails closed (an error, never a partial list) on a
 * repeated channel. A late 401, 403 or workspace 404 latches the visit, as the conversation list does. Nothing is retried
 * automatically and nothing is kept once the reader leaves its key.
 */
export function useInboxChannelRoster({
  client,
  workspaceId,
  expectedMemberId,
  keyPrefix,
  visit,
  ready,
}: InboxChannelRosterParams): InboxChannelRosterView & { epoch: number } {
  const queryClient = useQueryClient();
  const lifecycle = useInboxRefreshCoordinator();
  const lifecycleActive = useInboxRefreshActive();
  const instance = useId();
  const prefixSignature = JSON.stringify(keyPrefix);
  const signature = JSON.stringify([prefixSignature, workspaceId, expectedMemberId, ready]);
  // Adjusting state during render makes the new epoch visible to this very render and to nothing older.
  const [reader, setReader] = useState({ signature, epoch: 0 });
  let epoch = reader.epoch;
  if (reader.signature !== signature) {
    epoch += 1;
    setReader({ signature, epoch });
  }
  const reads = useRef(0);
  const live = useRef({ mounted: false, epoch: -1 });
  useLayoutEffect(() => {
    live.current = { mounted: true, epoch };
    return () => {
      live.current = { mounted: false, epoch: -1 };
    };
  }, [epoch]);
  const queryKey = useMemo(
    () => [...(JSON.parse(prefixSignature) as unknown[]), instance, epoch],
    [prefixSignature, instance, epoch]
  );
  const query = useQuery<InboxChannelRosterRead>({
    queryKey,
    enabled: ready && !visit.refused && lifecycleActive,
    ...(lifecycle ? { networkMode: 'always' as const } : {}),
    queryFn: async ({ signal }) => {
      // Live means: still this mounted reader's epoch, ready, an open visit and an unaborted request.
      const isLive = () =>
        !signal.aborted &&
        ready &&
        (!lifecycle || (lifecycle.isActive() && onlineManager.isOnline())) &&
        live.current.mounted &&
        live.current.epoch === epoch &&
        visit.isCurrent();
      if (!isLive()) throw new StaleInboxReadError();
      const channels: InboxChannelRosterItem[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      try {
        for (let pageNumber = 1; pageNumber <= INBOX_CHANNEL_ROSTER_MAX_PAGES; pageNumber += 1) {
          const page = await withInboxRequestSignal(signal, visit.signal, (requestSignal) =>
            listInboxChannelRoster(
              client,
              workspaceId,
              { cursor },
              { signal: requestSignal, expectedMemberId }
            )
          );
          // A late success from a retired read is dropped before it can touch the roster.
          if (!isLive()) throw new StaleInboxReadError();
          for (const channel of page.items) {
            const id = channel.id.toLowerCase();
            if (seen.has(id)) throw new Error('Unexpected channel roster.');
            seen.add(id);
            channels.push(channel);
          }
          if (!page.cursor) return { channels, truncated: false, token: (reads.current += 1) };
          cursor = page.cursor;
        }
        return { channels, truncated: true, token: (reads.current += 1) };
      } catch (error) {
        // A late denial from the same identity still latches it, even when its read has been retired.
        if (isRefusalError(error)) visit.refuse();
        throw error;
      }
    },
    gcTime: 0,
    retry: false,
    staleTime: lifecycle ? Infinity : 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const accessLost = visit.refused || isRefusalError(query.error);
  useLayoutEffect(() => {
    if (!accessLost) return;
    void queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.removeQueries({ queryKey, exact: true });
  }, [accessLost, queryClient, queryKey]);
  // Leaving this key (any epoch change, readiness loss or unmount) cancels and purges the roster.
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
    (!lifecycle || (lifecycle.isActive() && onlineManager.isOnline())) &&
    live.current.mounted &&
    live.current.epoch === epoch &&
    visit.isCurrent() &&
    !accessLost;
  const data = accessLost || query.isError ? undefined : query.data;
  const channels = data?.channels ?? [];
  // The choices are authoritative only for a settled read: while a read is running or paused the cached list is stale.
  const settled = query.fetchStatus === 'idle' && !query.isFetching;
  let status: InboxChannelRosterStatus = 'loading';
  if (!ready || accessLost) status = 'idle';
  else if (query.isError) status = 'error';
  else if (data && settled) status = channels.length ? 'ready' : 'empty';
  // The live proof: the token of the current settled read, read from the cache at call time.
  const currentToken = () => {
    if (!isCurrent()) return undefined;
    const state = queryClient.getQueryState<InboxChannelRosterRead>(queryKey);
    if (!state || state.status !== 'success' || state.fetchStatus !== 'idle') return undefined;
    return state.data?.token;
  };
  // Asks for a fresh read only from the current epoch and only when none is already running.
  const refetchNow = () => {
    if (!isCurrent()) return;
    if (lifecycle) {
      if (queryClient.getQueryState(queryKey)?.fetchStatus === 'idle')
        void query.refetch({ cancelRefetch: false });
    } else if (!query.isFetching) void query.refetch();
  };
  useInboxRefreshTarget(queryKey, {
    refresh: async (requestedAt) => {
      const state = queryClient.getQueryState(queryKey);
      if (
        isCurrent() &&
        state?.fetchStatus === 'idle' &&
        (requestedAt === null || state.status !== 'success' || state.dataUpdatedAt < requestedAt)
      )
        await query.refetch({ cancelRefetch: false });
    },
    cancel: () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
    },
  });
  return {
    epoch,
    status,
    channels,
    truncated: data?.truncated ?? false,
    token: status === 'ready' || status === 'empty' ? data?.token : undefined,
    currentToken,
    refresh: refetchNow,
    retry: refetchNow,
  };
}
