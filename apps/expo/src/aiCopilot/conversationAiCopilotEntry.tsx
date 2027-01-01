import { useApiClient } from '@repo/api-client';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { inboxKeys } from '@/inbox/received/hooks';
import type { InboxScope } from '@/inbox/received/types';
import { isRefusalError, isThreadNotFoundError, useInboxVisit } from '@/inbox/received/visit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import {
  useWorkspaceWriteCapabilities,
  type CapabilityConnectionProof,
} from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { AiCopilotHost } from './aiCopilotHost';
import type { AiCopilotThreadAuthority, CopyText } from './types';
import { canUseAiCopilot } from './utils';

const noSubscription = () => () => undefined;
const noSelection = () => null;
let nextOpening = 0;

type ExactProof = CapabilityConnectionProof & {
  signal: AbortSignal;
  isCurrent: () => boolean;
  retire: () => void;
};

/** An exact, monotonic proof for one root/child/cache registration, not a reusable online boolean. */
function createExactProof(
  readCurrent: () => boolean,
  subscribeSource: (notify: () => void) => () => void
): ExactProof {
  const controller = new AbortController();
  const epoch = ++nextOpening;
  let proved = false;
  let retired = false;
  const read = () => {
    if (retired) return null;
    if (readCurrent()) {
      proved = true;
      return epoch;
    }
    // An initially uncommitted child can become ready once. A previously live opening
    // is never revived by a detail refetch, focus/selection ABA or a new login.
    if (proved) retired = true;
    return null;
  };
  const retire = () => {
    retired = true;
    controller.abort();
  };
  return {
    getSnapshot: read,
    signal: controller.signal,
    isCurrent: () => read() === epoch && !controller.signal.aborted,
    retire,
    subscribe(notify) {
      let snapshot = read();
      const check = () => {
        const next = read();
        if (retired) retire();
        if (next !== snapshot) {
          snapshot = next;
          notify();
        }
      };
      const release = subscribeSource(check);
      check();
      return release;
    },
  };
}

function useRegisteredProof(proof: ExactProof, renew: () => void) {
  useLayoutEffect(() => {
    if (proof.signal.aborted) {
      renew();
      return;
    }
    return proof.retire;
  }, [proof, renew]);
  return useSyncExternalStore(proof.subscribe, proof.getSnapshot, noSelection);
}

export type ConversationAiCopilotEntryProps = {
  /** Exact V4 child scope, not the reader's parent/list scope. */
  scope: InboxScope;
  conversationId: string;
  /** Captured V4 detail/timeline generation; must read the owning registration imperatively. */
  isThreadCurrent: () => boolean;
  onThreadGone: (conversationId: string) => void;
  copyText?: CopyText;
  topInset?: number;
  bottomInset?: number;
};

/**
 * Staged entry for the actual Inbox conversation. No composer or order action is mounted here.
 * It supplies the existing draft review UI only once both exact thread reads and a fresh
 * matching canonical member/grant snapshot are authoritative. The production route must remain
 * gated until its additive mount and actual acceptance are reviewed separately.
 */
export function ConversationAiCopilotEntry({
  scope,
  conversationId,
  isThreadCurrent,
  onThreadGone,
  copyText,
  topInset,
  bottomInset,
}: ConversationAiCopilotEntryProps) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const visit = useInboxVisit();
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const { selectedWorkspace, selectionProof, isSelectionReady } = useWorkspaceContext();
  const selection = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? noSelection,
    noSelection
  );
  const permissions = selectedWorkspace?.permissions ?? [];
  const fingerprint = [...permissions].sort().join(',');
  const authorized = isSelectionReady && canUseAiCopilot(permissions);
  // Bind the child once, independently of parent render updates. Even an erroneously
  // retained isThreadCurrent callback cannot give this same child a replacement
  // root, member, client or selection receipt after an ABA.
  const childBinding = useMemo(
    () => ({
      rootProof,
      selection,
      client,
      userId: scope.userId,
      workspaceId: scope.workspaceId,
      memberId: scope.memberId,
      fingerprint: scope.permissionFingerprint,
      visitId: scope.visitId,
    }),
    // The immutable child registration, not a later render's authority, owns this binding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope.commandOpening, scope.threadOpeningId]
  );
  const [registration, renew] = useReducer((n: number) => n + 1, 0);
  const proof = useMemo(() => {
    const detailKey = inboxKeys.conversation(scope, conversationId);
    const timelineKey = inboxKeys.timeline(scope, conversationId);
    const detail = queryClient.getQueryState(detailKey);
    const timeline = queryClient.getQueryState(timelineKey);
    const cache = queryClient.getQueryCache();
    const detailQuery = cache.find({ queryKey: detailKey, exact: true });
    const timelineQuery = cache.find({ queryKey: timelineKey, exact: true });
    const child = scope.commandOpening;
    return createExactProof(
      () =>
        Boolean(
          authorized &&
          childBinding.rootProof === rootProof &&
          childBinding.selection === selection &&
          childBinding.client === client &&
          childBinding.userId === scope.userId &&
          childBinding.workspaceId === scope.workspaceId &&
          childBinding.memberId === scope.memberId &&
          childBinding.fingerprint === scope.permissionFingerprint &&
          childBinding.visitId === scope.visitId &&
          rootProof?.authority.kind === 'signed-in' &&
          root?.isCurrent(rootProof) &&
          rootProof.access?.canUseWorkspace &&
          rootProof.authority.userId === scope.userId &&
          selection &&
          selectionProof?.getSnapshot() === selection &&
          selection.authority?.client === client &&
          selection.authority.userId === scope.userId &&
          selection.authority.sessionId === rootProof.authority.sessionId &&
          selection.workspaceId === scope.workspaceId &&
          selection.permissionFingerprint === fingerprint &&
          scope.permissionFingerprint === fingerprint &&
          scope.threadOpeningId &&
          scope.memberId &&
          visit.id === scope.visitId &&
          visit.isOpen() &&
          child?.isCurrent() &&
          !child.signal.aborted &&
          isThreadCurrent() &&
          onlineManager.isOnline() &&
          AppState.currentState === 'active' &&
          detail?.status === 'success' &&
          detail.fetchStatus === 'idle' &&
          timeline?.status === 'success' &&
          timeline.fetchStatus === 'idle' &&
          queryClient.getQueryState(detailKey) === detail &&
          queryClient.getQueryState(timelineKey) === timeline
        ),
      (notify) => {
        const releases = [
          cache.subscribe((event) => {
            if (
              (event.query === detailQuery || event.query === timelineQuery) &&
              (event.type === 'updated' || event.type === 'removed')
            )
              notify();
          }),
          visit.subscribe(notify),
          selectionProof?.subscribe(notify),
          onlineManager.subscribe(notify),
        ];
        child?.signal.addEventListener('abort', notify, { once: true });
        return () => {
          child?.signal.removeEventListener('abort', notify);
          releases.forEach((release) => release?.());
        };
      }
    );
    // registration renews a retired StrictMode setup; callbacks retain the old proof.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    scope,
    childBinding,
    conversationId,
    isThreadCurrent,
    queryClient,
    visit,
    root,
    rootProof,
    selection,
    selectionProof,
    client,
    authorized,
    fingerprint,
    registration,
  ]);
  const threadEpoch = useRegisteredProof(proof, renew);
  const capabilities = useWorkspaceWriteCapabilities({
    enabled: threadEpoch !== null,
    visitId: threadEpoch ?? 'unavailable',
    connection: proof,
    onAccessRefused: (error) => {
      if (isRefusalError(error)) visit.latchDenied();
    },
  });
  const capability = capabilities.capability;
  const matches =
    capability !== null &&
    capability.workspaceId === scope.workspaceId &&
    capability.memberId === scope.memberId &&
    capability.permissions.slice().sort().join(',') === fingerprint;
  useLayoutEffect(() => {
    if (capability && !matches && proof.isCurrent()) visit.latchDenied();
  }, [capability, matches, proof, visit]);
  const [hostRegistration, renewHost] = useReducer((n: number) => n + 1, 0);
  const host = useMemo(() => {
    const isCapabilityCurrent = capabilities.isCurrent;
    return createExactProof(
      () => matches && proof.isCurrent() && isCapabilityCurrent(capability),
      (notify) => {
        const stopCache = queryClient.getQueryCache().subscribe((event) => {
          // Query construction emits 'added' during render; never abort a child
          // from that unrelated event. Actual cache updates/removals and the
          // parent's synchronous retirement still invalidate the exact proof.
          if (event.type === 'updated' || event.type === 'removed') notify();
        });
        const stopVisit = visit.subscribe(notify);
        proof.signal.addEventListener('abort', notify, { once: true });
        return () => {
          stopCache();
          stopVisit();
          proof.signal.removeEventListener('abort', notify);
        };
      }
    );
    // The exact successful capability object and its originating registration are captured.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proof, capability, matches, queryClient, visit, hostRegistration]);
  const hostEpoch = useRegisteredProof(host, renewHost);
  const userId = rootProof?.authority.kind === 'signed-in' ? rootProof.authority.userId : '';
  const sessionId = rootProof?.authority.kind === 'signed-in' ? rootProof.authority.sessionId : '';
  const authority = useMemo<AiCopilotThreadAuthority>(
    () => ({
      userId,
      sessionId,
      signal: host.signal,
      isCurrent: host.isCurrent,
      onRefusal(error) {
        // The identity latch belongs to the original visit, even after moving away.
        if (isRefusalError(error)) visit.latchDenied();
        else if (isThreadNotFoundError(error) && host.isCurrent()) onThreadGone(conversationId);
      },
    }),
    [userId, sessionId, host, visit, onThreadGone, conversationId]
  );
  if (
    threadEpoch === null ||
    hostEpoch === null ||
    !matches ||
    !authorized ||
    !userId ||
    !sessionId
  )
    return null;
  return (
    <AiCopilotHost
      key={hostEpoch}
      conversationId={conversationId}
      actorProof={capabilities}
      connection={host}
      authority={authority}
      copyText={copyText}
      topInset={topInset}
      bottomInset={bottomInset}
    />
  );
}
