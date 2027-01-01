import { useApiClient } from '@repo/api-client';
import { Banner, Button, EmptyState, LoadingScreen, Screen } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useState, useSyncExternalStore } from 'react';

import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { MEMBERS_COPY, MEMBERS_VIEW_PERMISSION } from './constants';
import { MembersScreen } from './membersScreen';
import type { MemberOpening } from './types';

const unavailable = () => null;
const noSubscription = () => () => undefined;

/** Binds the actual team reader to the current root session, selection and verified member receipt. */
export function MembersRouteScreen() {
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const root = useRootSessionDispatch();
  const proof = root?.proof;
  const session = proof?.authority.kind === 'signed-in' ? proof.authority : null;
  const client = useApiClient();
  const cache = useQueryClient();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const receipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailable,
    unavailable
  );
  const workspaceId = selectedWorkspace?.id;
  const permissions = selectedWorkspace?.permissions;
  const fingerprint = permissions?.slice().sort().join(',');
  const mayView = Boolean(permissions?.includes(MEMBERS_VIEW_PERMISSION));
  const settled = Boolean(
    proof?.access?.canUseWorkspace &&
    session &&
    root &&
    isSelectionReady &&
    workspaceId &&
    selectionProof &&
    receipt?.workspaceId === workspaceId &&
    receipt.permissionFingerprint === fingerprint &&
    receipt.authority?.userId === session.userId &&
    receipt.authority.sessionId === session.sessionId &&
    receipt.authority.client === client
  );
  const visitId = useId();
  // This read-only proof is available to members without any write capability; the existing gate
  // flags are not used to decide whether someone can view the roster.
  const capability = useWorkspaceWriteCapabilities({ enabled: settled && mayView, visitId });
  const member = capability.capability;
  const verified =
    settled &&
    mayView &&
    member !== null &&
    member.workspaceId === workspaceId &&
    member.permissions.slice().sort().join(',') === fingerprint;
  const opening = useMemo<MemberOpening | null>(() => {
    if (!verified || !member || !root || !proof || !selectionProof || !receipt) return null;
    return {
      memberId: member.memberId,
      isCurrent: () =>
        root.isCurrent(proof) &&
        selectionProof.getSnapshot() === receipt &&
        capability.isCurrent(member),
      subscribe: (notify) => {
        const clearSelection = selectionProof.subscribe(notify);
        const clearCache = cache.getQueryCache().subscribe(notify);
        return () => {
          clearSelection();
          clearCache();
        };
      },
    };
    // The returned capability object is the exact immutable attempt proof. Its captured verifier
    // must not retarget to a subsequent read of the same member.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verified, member, root, proof, selectionProof, receipt, cache]);
  const scopeKey =
    opening && session && workspaceId
      ? JSON.stringify([
          session.userId,
          session.sessionId,
          proof?.identityEpoch,
          revision,
          workspaceId,
          opening.memberId,
          fingerprint,
        ])
      : null;
  const [last, setLast] = useState<{ key: string; workspaceId: string } | null>(null);
  if (scopeKey && workspaceId && last?.key !== scopeKey) setLast({ key: scopeKey, workspaceId });
  // Keep the mounted uncertainty/refusal owner across a temporary same-auth proof gap. A
  // different settled workspace/member/client gets a new key, never an old roster.
  const bound = scopeKey && workspaceId ? { key: scopeKey, workspaceId } : last;
  if (settled && !mayView) {
    return (
      <Screen>
        <EmptyState description={MEMBERS_COPY.deniedDescription} title={MEMBERS_COPY.deniedTitle} />
      </Screen>
    );
  }
  const retryProof = () => {
    if (settled && root?.isCurrent(proof) && selectionProof?.getSnapshot() === receipt)
      void capability.refresh();
  };
  const authorityError =
    settled && mayView && !opening && capability.error ? (
      isPrivateReadRefusal(capability.error) ? (
        <Screen>
          <EmptyState
            description={MEMBERS_COPY.deniedDescription}
            title={MEMBERS_COPY.deniedTitle}
          />
        </Screen>
      ) : (
        <Screen>
          <Banner tone="error">{MEMBERS_COPY.loadFailed}</Banner>
          <Button label={MEMBERS_COPY.retry} onPress={retryProof} variant="secondary" />
        </Screen>
      )
    ) : null;
  if (!bound || (workspaceId && workspaceId !== bound.workspaceId))
    return authorityError ?? <LoadingScreen />;
  return (
    <MembersScreen
      key={bound.key}
      ready={Boolean(scopeKey && opening)}
      opening={opening}
      authorityError={authorityError}
      scopeKey={bound.key}
      workspaceId={bound.workspaceId}
    />
  );
}
