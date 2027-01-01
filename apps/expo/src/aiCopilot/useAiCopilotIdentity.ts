import { useApiClient } from '@repo/api-client';
import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import type { AiCopilotActorProof, AiCopilotIdentity } from './types';
import { canUseAiCopilot, getClientIdentity } from './utils';

/**
 * Reads the live actor, session, API client, workspace selection, grants and conversation and folds them into
 * one comparable key. The host and the panel both use it, so a request, an opening and a refusal are always
 * compared against the same identity. The session must belong to the user it is presented with, and it is not
 * ready while pending, refetching or errored.
 */
export function useAiCopilotIdentity(
  conversationId: string,
  actorProof: AiCopilotActorProof
): AiCopilotIdentity {
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();

  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const coherent = !!userId?.trim() && !!sessionId?.trim() && data?.session?.userId === userId;
  const permissions = selectedWorkspace?.permissions ?? [];
  const authorized = !!selectedWorkspace && canUseAiCopilot(permissions);
  const proof = actorProof?.capability ?? null;
  const validatedProof = workspaceWriteCapabilitiesSchema.safeParse(proof);
  const matchingProof =
    validatedProof.success &&
    validatedProof.data.workspaceId === selectedWorkspace?.id &&
    validatedProof.data.permissions.slice().sort().join(',') ===
      permissions.slice().sort().join(',');
  const authSettled = !isPending && !isRefetching && !error;
  const signedOut = authSettled && data === null;
  const settledShape =
    authSettled &&
    isSelectionReady &&
    coherent &&
    matchingProof &&
    typeof actorProof?.isCurrent === 'function';
  // The exact canonical controller, not a structurally matching cached body, is the authority.
  // React checks the snapshot again after the parent registration commits. Cache subscription
  // observes refetch/refusal without creating any new query or network request.
  const subscribeProof = useCallback(
    (notify: () => void) => queryClient.getQueryCache().subscribe(() => notify()),
    [queryClient]
  );
  const readProof = () => settledShape && proof !== null && actorProof.isCurrent(proof) === true;
  const ready = useSyncExternalStore(subscribeProof, readProof, () => false);
  const scopeKey =
    coherent && selectedWorkspace && matchingProof
      ? JSON.stringify([
          userId,
          sessionId,
          getClientIdentity(client),
          getClientIdentity(queryClient),
          selectedWorkspace.id,
          validatedProof.data.memberId,
          conversationId,
          [...permissions].sort(),
        ])
      : null;
  return {
    scopeKey,
    signedOut,
    ready,
    authorized,
    workspaceId: selectedWorkspace?.id,
    memberId: matchingProof ? validatedProof.data.memberId : undefined,
    permissions,
    isProofCurrent: () => ready && readProof(),
  };
}
