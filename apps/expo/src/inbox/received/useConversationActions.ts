import { useApiClient } from '@repo/api-client';
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query';

import { useInboxRefreshCoordinator } from '../lifecycle/inboxRefreshBoundary';

import { markInboxConversationUnread, setInboxConversationStatus } from './api';
import { inboxKeys } from './hooks';
import { withInboxCommandDispatchGuard } from './requestSignal';
import type { ConversationActionRequest, InboxScope } from './types';
import { InboxVisitClosedError, runInVisit, useInboxVisit } from './visit';

// Runs one seller action (resolve, reopen or mark unread) on the open conversation and then reloads the list, counts and thread from
// the server; nothing is guessed locally. It sends only from the live thread registration of an open visit, with the detail settled
// and the device online, and never retries: the action is either sent now or fails now. The server checks the permission and the
// session actor again, and a real refusal latches the visit like any other request.
export function useConversationActions(
  scope: InboxScope,
  conversationId: string,
  isCurrent: (generation: object | number) => boolean,
  isOpeningCurrent: (opening: object) => boolean
) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const queryClient = useQueryClient();
  const lifecycle = useInboxRefreshCoordinator();
  return useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: ({ action, generation, opening }: ConversationActionRequest) =>
      runInVisit(visit, async () => {
        const canDispatch = () => {
          if (
            (lifecycle && !lifecycle.isActive()) ||
            !isCurrent(generation) ||
            !isOpeningCurrent(opening) ||
            scope.commandOpening?.isCurrent() !== true ||
            !onlineManager.isOnline()
          )
            return false;
          const detail = queryClient.getQueryState(inboxKeys.conversation(scope, conversationId));
          const timeline = queryClient.getQueryState(inboxKeys.timeline(scope, conversationId));
          return (
            detail?.status === 'success' &&
            detail.fetchStatus === 'idle' &&
            timeline?.status === 'success' &&
            timeline.fetchStatus === 'idle'
          );
        };
        await withInboxCommandDispatchGuard(scope.commandOpening?.signal, canDispatch, (signal) =>
          action === 'unread'
            ? markInboxConversationUnread(client, scope.workspaceId, conversationId, {
                expectedMemberId: scope.memberId,
                signal,
              })
            : setInboxConversationStatus(
                client,
                scope.workspaceId,
                conversationId,
                action === 'resolve' ? 'resolved' : 'open',
                { expectedMemberId: scope.memberId, signal }
              )
        );
        if (!isOpeningCurrent(opening)) throw new InboxVisitClosedError();
      }),
    onSuccess: (_value, request) => {
      if (!visit.isOpen() || !isOpeningCurrent(request.opening)) return;
      if (lifecycle) {
        lifecycle.requestRefresh();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: inboxKeys.scope(scope) });
    },
  });
}
