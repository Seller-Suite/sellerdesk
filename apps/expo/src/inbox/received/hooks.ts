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
import { useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { getInboxConversation, listInboxTimeline, markInboxConversationRead } from './api';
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
    [...inboxKeys.scope(scope), 'conversation', conversationId] as const,
  timeline: (scope: InboxScope, conversationId: string) =>
    [...inboxKeys.scope(scope), 'timeline', conversationId] as const,
};

// Reads one conversation's detail; it is skipped until a conversation is selected.
export function useInboxConversation(scope: InboxScope, conversationId: string | undefined) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const denied = useVisitDenied();
  return useQuery({
    queryKey: inboxKeys.conversation(scope, conversationId ?? ''),
    queryFn: ({ signal }) =>
      runInVisit(visit, () =>
        getInboxConversation(client, scope.workspaceId, conversationId ?? '', { signal })
      ),
    enabled: Boolean(conversationId) && !denied,
    gcTime: 0,
  });
}

// Pages a conversation's messages newest-first; older pages load only when the seller asks for them.
export function useInboxTimeline(scope: InboxScope, conversationId: string | undefined) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const denied = useVisitDenied();
  return useInfiniteQuery({
    queryKey: inboxKeys.timeline(scope, conversationId ?? ''),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      runInVisit(visit, () =>
        listInboxTimeline(
          client,
          scope.workspaceId,
          conversationId ?? '',
          { cursor: pageParam, limit: TIMELINE_PAGE_SIZE },
          { signal }
        )
      ),
    getNextPageParam: (page) => page.cursor ?? undefined,
    enabled: Boolean(conversationId) && !denied,
    gcTime: 0,
  });
}

// Tells whether this visit was refused; it re-renders the caller the moment a refusal latches and never goes back.
export function useVisitDenied(): boolean {
  const visit = useInboxVisit();
  return useSyncExternalStore(visit.subscribe, visit.isDenied, visit.isDenied);
}

// Hands the list reader the visit it runs in: whether it was refused, how to latch a refusal for the whole identity, and whether it
// is open right now. The reader asks isCurrent at the moment it starts or dispatches, so a retired or refused visit reads nothing.
export function useInboxListVisit(): InboxReadVisit {
  const visit = useInboxVisit();
  const refused = useVisitDenied();
  return useMemo(
    () => ({ refused, refuse: visit.latchDenied, isCurrent: visit.isOpen }),
    [refused, visit]
  );
}

// Tells whether the query client's online state says the device is connected, and re-renders the caller the moment it changes.
// The state is only as good as the source feeding onlineManager: the browser's online and offline events on web, and on
// native nothing in this app yet, so there it only turns false through code that sets it; a failed request still shows as an error.
export function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true
  );
}

// Tells whether the app is in the foreground; reading a thread in the background must not mark it read.
export function useAppActive(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const subscription = AppState.addEventListener('change', onChange);
      return () => subscription.remove();
    },
    () => AppState.currentState === 'active',
    () => true
  );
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
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: (request: MarkReadRequest) =>
      runInVisit(visit, async () => {
        if (!isCurrent(request)) throw new InboxVisitClosedError();
        if (!hasFreshReadProof(queryClient, scope, conversationId, request.throughMessageId))
          throw new InboxVisitClosedError();
        await markInboxConversationRead(client, scope.workspaceId, conversationId, {
          throughMessageId: request.throughMessageId,
        });
      }),
    onSuccess: () => {
      if (!visit.isOpen()) return;
      void queryClient.invalidateQueries({
        queryKey: [...inboxKeys.scope(scope), 'conversations'],
      });
      void queryClient.invalidateQueries({
        queryKey: inboxKeys.conversation(scope, conversationId),
      });
    },
  });
}
