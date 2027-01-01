import { useApiClient } from '@repo/api-client';
import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

import type { AiCopilotActorProof, AiCopilotConnectionProof, AiCopilotIdentity } from './types';
import { canUseAiCopilot, getClientIdentity } from './utils';

/** Subscribes to nothing, for the default where no connection proof is supplied. */
const subscribeNoConnection = () => () => undefined;
/** Reads no connection generation, for the default where no connection proof is supplied. */
const readNoConnection = () => null;

/**
 * Reads the live actor, session, API client, workspace selection, grants and conversation and folds them into
 * one comparable key. The host and the panel both use it, so a request, an opening and a refusal are always
 * compared against the same identity. The session must belong to the user it is presented with, and it is not
 * ready while pending, refetching or errored. When a connection proof is supplied, it is also not ready while
 * that proof is unavailable, and every check compares the live generation with the one this read saw, so an
 * offline and online return is never mistaken for an unbroken connection. The proof's source object is part of
 * the identity too: each time it is replaced, removed or added again, a new source generation starts, even
 * when the new source reports the same number, and a callback built for an earlier generation is refused as
 * soon as the new generation commits: each check reads the live registration, not its own render.
 * Without a proof, nothing changes.
 */
export function useAiCopilotIdentity(
  conversationId: string,
  actorProof: AiCopilotActorProof,
  connection?: AiCopilotConnectionProof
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
  const connectionEpoch = useSyncExternalStore(
    connection ? connection.subscribe : subscribeNoConnection,
    connection ? connection.getSnapshot : readNoConnection,
    readNoConnection
  );
  // A new source starts a new generation, so removing and adding the same object again is never an unbroken link.
  const [registration, setRegistration] = useState({ source: connection, generation: 0 });
  const connectionGeneration = registration.generation;
  // The generation live callbacks must belong to: registered on commit and cleared on unmount.
  const liveConnectionGeneration = useRef<number | null>(null);
  if (registration.source !== connection) {
    setRegistration({ source: connection, generation: registration.generation + 1 });
  }
  useLayoutEffect(() => {
    liveConnectionGeneration.current = connectionGeneration;
  });
  useLayoutEffect(
    () => () => {
      liveConnectionGeneration.current = null;
    },
    []
  );
  const connectionSettled = !connection || connectionEpoch !== null;
  const authSettled = !isPending && !isRefetching && !error;
  const signedOut = authSettled && data === null;
  const settledShape =
    authSettled &&
    isSelectionReady &&
    coherent &&
    matchingProof &&
    connectionSettled &&
    typeof actorProof?.isCurrent === 'function';
  // The exact canonical controller, not a structurally matching cached body, is the authority.
  // React checks the snapshot again after the parent registration commits. Cache subscription
  // observes refetch/refusal without creating any new query or network request.
  const subscribeProof = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        // Building an unrelated/private query during another component's render
        // can emit 'added' synchronously. It is not a completed read or a refusal.
        // Imperative proof checks still read the actual registration at action time.
        if (event.type === 'updated' || event.type === 'removed') notify();
      }),
    [queryClient]
  );
  const readProof = () =>
    settledShape &&
    proof !== null &&
    (!connection || connection.getSnapshot() === connectionEpoch) &&
    actorProof.isCurrent(proof) === true;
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
    connectionKey: `${connectionGeneration}:${connection ? connectionEpoch : 'none'}`,
    ready,
    authorized,
    workspaceId: selectedWorkspace?.id,
    memberId: matchingProof ? validatedProof.data.memberId : undefined,
    permissions,
    isProofCurrent: () =>
      ready && liveConnectionGeneration.current === connectionGeneration && readProof(),
  };
}
