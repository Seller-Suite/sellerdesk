import { useApiClient } from '@repo/api-client';
import {
  onlineManager,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { refreshInboxFirstPage } from '../lifecycle/firstPage';
import {
  useInboxRefreshActive,
  useInboxRefreshCoordinator,
  useInboxRefreshOnline,
  useInboxRefreshTarget,
} from '../lifecycle/inboxRefreshBoundary';

import { getInboxConversation, listInboxTimeline, markInboxConversationRead } from './api';
import { withInboxCommandDispatchGuard, withInboxRequestSignal } from './requestSignal';
import { INBOX_QUERY_ROOT, TIMELINE_PAGE_SIZE } from './constants';
import type { InboxReadVisit } from '../filters/types';

import type { InboxScope, MarkReadRequest, TimelinePage } from './types';
import { findNewestMessageId } from './utils';
import { InboxVisitClosedError, runInVisit, useInboxVisit } from './visit';

// Cache keys carry the user and the workspace first, so a switch or a sign-out can never serve another tenant's data.
export const inboxKeys = {
  scope: ({
    userId,
    workspaceId,
    visitId,
  }: Pick<InboxScope, 'userId' | 'workspaceId' | 'visitId'>) =>
    [INBOX_QUERY_ROOT, userId, workspaceId, visitId] as const,
  conversations: (scope: InboxScope) => [...inboxKeys.scope(scope), 'conversations'] as const,
  channels: (scope: InboxScope) => [...inboxKeys.scope(scope), 'channels'] as const,
  conversation: (scope: InboxScope, conversationId: string) =>
    [
      ...inboxKeys.scope(scope),
      'conversation',
      conversationId,
      ...(scope.threadOpeningId ? [scope.threadOpeningId] : []),
    ] as const,
  timeline: (scope: InboxScope, conversationId: string) =>
    [
      ...inboxKeys.scope(scope),
      'timeline',
      conversationId,
      ...(scope.threadOpeningId ? [scope.threadOpeningId] : []),
    ] as const,
};

// Ties a detail or timeline reader to its exact committed visit, client and subject registration.
function useThreadRead(
  scope: InboxScope,
  conversationId: string | undefined,
  kind: 'conversation' | 'timeline'
) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const denied = useVisitDenied();
  const lifecycle = useInboxRefreshCoordinator();
  const active = useInboxRefreshActive();
  const queryClient = useQueryClient();
  const { userId, workspaceId, visitId, memberId } = scope;
  const key = useMemo(
    () =>
      inboxKeys[kind](
        {
          userId,
          workspaceId,
          visitId,
          timezone: scope.timezone,
          canMarkRead: scope.canMarkRead,
          memberId,
          threadOpeningId: scope.threadOpeningId,
        },
        conversationId ?? ''
      ),
    [
      userId,
      workspaceId,
      visitId,
      memberId,
      scope.timezone,
      scope.canMarkRead,
      scope.threadOpeningId,
      conversationId,
      kind,
    ]
  );
  // Include the actual client and visit in the registration, even if the subject's id happens to repeat.
  const identity = useMemo(
    () => ({ key, client, visit, opening: scope.commandOpening }),
    [key, client, visit, scope.commandOpening]
  );
  const current = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = identity;
    return () => {
      current.current = undefined;
      void queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.removeQueries({ queryKey: key, exact: true });
    };
  }, [identity, lifecycle, queryClient, key]);
  const isCurrent = () =>
    Boolean(conversationId) &&
    current.current === identity &&
    visit.isOpen() &&
    (scope.commandOpening?.isCurrent() ?? true) &&
    !scope.commandOpening?.signal.aborted &&
    onlineManager.isOnline() &&
    (!lifecycle || lifecycle.isActive());
  return {
    client,
    visit,
    lifecycle,
    active,
    queryClient,
    queryKey: key,
    identity,
    isCurrent,
    enabled: Boolean(conversationId) && !denied && active,
  };
}

// Reads one conversation's detail; it is skipped until a conversation is selected.
export function useInboxConversation(scope: InboxScope, conversationId: string | undefined) {
  const { client, visit, lifecycle, queryClient, queryKey, identity, isCurrent, enabled } =
    useThreadRead(scope, conversationId, 'conversation');
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      runInVisit(visit, async () => {
        if (!isCurrent() || signal.aborted) throw new InboxVisitClosedError();
        const data = await withInboxRequestSignal(
          signal,
          scope.commandOpening?.signal,
          (requestSignal) =>
            getInboxConversation(client, scope.workspaceId, conversationId ?? '', {
              signal: requestSignal,
              expectedMemberId: scope.memberId,
              isCurrent,
            })
        );
        if (!isCurrent() || signal.aborted) throw new InboxVisitClosedError();
        return data;
      }),
    enabled,
    gcTime: 0,
    ...(lifecycle
      ? {
          staleTime: Infinity,
          retry: false,
          networkMode: 'always' as const,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
        }
      : {}),
  });
  useInboxRefreshTarget(identity, {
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
    ...query,
    refetch: () => (isCurrent() ? query.refetch({ cancelRefetch: false }) : Promise.resolve(query)),
  };
}

// Pages a conversation's messages newest-first; older pages load only when the seller asks for them.
export function useInboxTimeline(scope: InboxScope, conversationId: string | undefined) {
  const { client, visit, lifecycle, queryClient, queryKey, identity, isCurrent, enabled } =
    useThreadRead(scope, conversationId, 'timeline');
  // The same scoped typed transport serves initial reads, older pages and the head refresh.
  const readPage = (pageParam: string | undefined, signal: AbortSignal) =>
    runInVisit(visit, async () => {
      if (!isCurrent() || signal.aborted) throw new InboxVisitClosedError();
      const data = await withInboxRequestSignal(
        signal,
        scope.commandOpening?.signal,
        (requestSignal) =>
          listInboxTimeline(
            client,
            scope.workspaceId,
            conversationId ?? '',
            { cursor: pageParam, limit: TIMELINE_PAGE_SIZE },
            { signal: requestSignal, expectedMemberId: scope.memberId, isCurrent }
          )
      );
      if (!isCurrent() || signal.aborted) throw new InboxVisitClosedError();
      return data;
    });
  const next = (page: TimelinePage) => page.cursor ?? undefined;
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => readPage(pageParam, signal),
    getNextPageParam: next,
    enabled,
    gcTime: 0,
    ...(lifecycle
      ? {
          staleTime: Infinity,
          retry: false,
          networkMode: 'always' as const,
          refetchOnWindowFocus: false,
          refetchOnReconnect: false,
        }
      : {}),
  });
  // Managed retries also read only the head; older pages remain an explicit pagination action.
  const refreshHead = (requestedAt: number | null = null) =>
    refreshInboxFirstPage({ queryClient, queryKey, read: readPage, next, isCurrent, requestedAt });
  useInboxRefreshTarget(identity, {
    refresh: refreshHead,
    cancel: () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
    },
  });
  return {
    ...query,
    refetch: () =>
      isCurrent()
        ? lifecycle
          ? refreshHead().catch(() => undefined)
          : query.refetch({ cancelRefetch: false })
        : Promise.resolve(query),
    fetchNextPage: () =>
      isCurrent() && queryClient.getQueryState(queryKey)?.fetchStatus === 'idle'
        ? query.fetchNextPage({ cancelRefetch: false })
        : Promise.resolve(query),
  };
}

// Tells whether this visit was refused; it re-renders the caller the moment a refusal latches and never goes back.
export function useVisitDenied(): boolean {
  const visit = useInboxVisit();
  return useSyncExternalStore(visit.subscribe, visit.isDenied, visit.isDenied);
}

// Hands the list reader the visit it runs in: whether it was refused, how to latch a refusal for the whole identity, and whether it
// is open right now. The reader asks isCurrent at the moment it starts or dispatches, so a retired or refused visit reads nothing.
export function useInboxListVisit(signal?: AbortSignal): InboxReadVisit {
  const visit = useInboxVisit();
  const refused = useVisitDenied();
  return useMemo(
    () => ({ refused, refuse: visit.latchDenied, isCurrent: visit.isOpen, signal }),
    [refused, visit, signal]
  );
}

// Tells whether the query client's online state says the device is connected, and re-renders the caller the moment it changes.
// The state is only as good as the source feeding onlineManager: the browser's online and offline events on web, and on
// native nothing in this app yet, so there it only turns false through code that sets it; a failed request still shows as an error.
export function useOnline(): boolean {
  const managedOnline = useInboxRefreshOnline();
  const queryOnline = useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true
  );
  return managedOnline && queryOnline;
}

// Tells whether the app is in the foreground and, when the live lifecycle is mounted, active (visible, focused and online);
// reading a thread in the background must not mark it read, and the answer changing is what retries a refused mark.
export function useAppActive(): boolean {
  const lifecycleActive = useInboxRefreshActive();
  const foreground = useSyncExternalStore(
    (onChange) => {
      const subscription = AppState.addEventListener('change', onChange);
      return () => subscription.remove();
    },
    () => AppState.currentState === 'active',
    () => true
  );
  return foreground && lifecycleActive;
}

// True only when the cache holds a settled, successful read of both the detail and the messages for this thread, the detail
// still shows something unread, the device is online, and the newest message is exactly the one the read would go through.
// A read through an older message, or from a read that is fetching, failed or paused, is never proved.
export function hasFreshReadProof(
  queryClient: QueryClient,
  scope: InboxScope,
  conversationId: string,
  throughMessageId: string
): boolean {
  if (!onlineManager.isOnline()) return false;
  const detail = queryClient.getQueryState<Awaited<ReturnType<typeof getInboxConversation>>>(
    inboxKeys.conversation(scope, conversationId)
  );
  const timeline = queryClient.getQueryState<InfiniteData<TimelinePage>>(
    inboxKeys.timeline(scope, conversationId)
  );
  if (detail?.status !== 'success' || detail.fetchStatus !== 'idle') return false;
  if (timeline?.status !== 'success' || timeline.fetchStatus !== 'idle') return false;
  if (!detail.data || !(detail.data.unreadCount > 0 || detail.data.forcedUnread)) return false;
  return findNewestMessageId(timeline.data?.pages[0]?.items) === throughMessageId;
}

// Marks a conversation read and then refetches the list, counts and detail from the server instead of guessing locally.
// The mutation never waits for the network: networkMode "always" and no retry mean a read is either sent now or fails now,
// never queued to replay later. At dispatch it asks isCurrent about the live thread registration and checks the cache proof,
// so a callback kept from an older render or thread, or a read through a stale message, can never reach the server.
export function useMarkConversationRead(
  scope: InboxScope,
  conversationId: string,
  isCurrent: (request: MarkReadRequest) => boolean
) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const queryClient = useQueryClient();
  const lifecycle = useInboxRefreshCoordinator();
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: (request: MarkReadRequest) =>
      runInVisit(visit, async () => {
        const canDispatch = () =>
          (!lifecycle || lifecycle.isActive()) &&
          isCurrent(request) &&
          scope.commandOpening?.isCurrent() === true &&
          hasFreshReadProof(queryClient, scope, conversationId, request.throughMessageId);
        await withInboxCommandDispatchGuard(scope.commandOpening?.signal, canDispatch, (signal) =>
          markInboxConversationRead(
            client,
            scope.workspaceId,
            conversationId,
            { throughMessageId: request.throughMessageId },
            { expectedMemberId: scope.memberId, signal }
          )
        );
        if (!isCurrent(request)) throw new InboxVisitClosedError();
      }),
    onSuccess: (_value, request) => {
      if (!visit.isOpen() || !isCurrent(request)) return;
      if (lifecycle) {
        lifecycle.requestRefresh();
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: [...inboxKeys.scope(scope), 'conversations'],
      });
      void queryClient.invalidateQueries({
        queryKey: inboxKeys.conversation(scope, conversationId),
      });
    },
  });
}
