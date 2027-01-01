import { workspaceWriteCapabilitiesSchema } from '@repo/contracts';
import { Screen } from '@repo/ui';
import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { ReadinessLoading, ReadinessUnavailable } from '../components/readinessStates';
import { InboxReadinessScreen } from '../screens/inboxReadinessScreen';
import type { ReadinessScope } from '../types';
import {
  buildReadinessScopeKey,
  ReadinessActorBindingError,
  ReadinessRetiredError,
} from '../utils';
import type { InboxSetupHostProps } from './types';
import { isReadinessSessionCoherent } from './utils';

/**
 * Staged read-only host. A current authoritative member proof is mandatory. Pending or incoherent
 * snapshots hide and retire the reader but keep its confirmed identity and refusal latch until a
 * newly settled identity or explicit settled logout. No proof is inferred from the workspace list.
 */
export function InboxSetupHost({
  session,
  selection,
  client,
  memberAuthority,
  reader,
  connectionEpoch,
  isOnline,
  isOnlineNow,
  onAccessLost,
}: InboxSetupHostProps) {
  const { selectedWorkspace, isSelectionReady } = selection;
  const [binding, setBinding] = useState({ client, revision: 0 });
  const revision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision });
  const queryClient = useQueryClient();
  const suppliedProof = memberAuthority.capability;
  const isCurrent = memberAuthority.isCurrent;
  const subscribe = useCallback(
    (notify: () => void) => {
      // Query construction can notify the cache during a child render. Batch the subscription
      // callback like TanStack observers; the snapshot and dispatch proof remain synchronous.
      return queryClient.getQueryCache().subscribe(notifyManager.batchCalls(notify));
    },
    [queryClient]
  );
  const proofCurrent = useCallback(
    () => suppliedProof !== null && isCurrent(suppliedProof),
    [suppliedProof, isCurrent]
  );
  // The canonical imperative proof registers at commit; cache updates also retire a stale rendered proof.
  const currentProof = useSyncExternalStore(subscribe, proofCurrent, () => false);
  const proof = currentProof ? suppliedProof : null;
  const userId = session.data?.user.id;
  const sessionId = session.data?.session?.id;
  const available = reader !== null && reader.client === client;
  const ready = Boolean(
    isReadinessSessionCoherent(session) &&
    isSelectionReady &&
    selectedWorkspace &&
    available &&
    proof &&
    workspaceWriteCapabilitiesSchema.safeParse(proof).success &&
    proof.workspaceId === selectedWorkspace.id &&
    [...proof.permissions].sort().join(',') === [...selectedWorkspace.permissions].sort().join(',')
  );
  // A new proof or reader for the same identity still retires the displayed private result.
  const [readBinding, setReadBinding] = useState({
    proof,
    reader,
    connectionEpoch,
    ready,
    revision,
    generation: 0,
  });
  const changed =
    readBinding.proof !== proof ||
    readBinding.reader !== reader ||
    readBinding.connectionEpoch !== connectionEpoch ||
    readBinding.ready !== ready ||
    readBinding.revision !== revision;
  const readGeneration = changed ? readBinding.generation + 1 : readBinding.generation;
  if (changed)
    setReadBinding({ proof, reader, connectionEpoch, ready, revision, generation: readGeneration });
  const candidate: ReadinessScope | null =
    ready && userId && sessionId && selectedWorkspace && proof
      ? {
          userId,
          sessionId,
          clientRevision: revision,
          workspaceId: selectedWorkspace.id,
          memberId: proof.memberId,
          role: selectedWorkspace.role,
          permissions: selectedWorkspace.permissions,
        }
      : null;
  const signedOut =
    !session.isPending && !session.isRefetching && !session.error && session.data === null;
  const [confirmed, setConfirmed] = useState<ReadinessScope | null>(candidate);
  const next = signedOut ? null : (candidate ?? confirmed);
  const key = next ? buildReadinessScopeKey(next) : null;
  const confirmedKey = confirmed ? buildReadinessScopeKey(confirmed) : null;
  if (key !== confirmedKey) setConfirmed(next);

  const current = useRef<{
    key: string;
    proof: typeof proof;
    epoch: number;
    reader: typeof reader;
  } | null>(null);
  useLayoutEffect(() => {
    const token =
      ready && key && proof && isOnline ? { key, proof, epoch: connectionEpoch, reader } : null;
    current.current = token;
    return () => {
      if (current.current === token) current.current = null;
    };
  }, [key, ready, proof, isOnline, connectionEpoch, reader]);
  // Captures the exact proof, reader and connectivity epoch. The staged actor-bound response must
  // identify the actual session/member/workspace; the existing workspace-only GET cannot do that.
  const workspaceId = next?.workspaceId;
  const memberId = next?.memberId;
  const expectedUser = next?.userId;
  const expectedSession = next?.sessionId;
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const live = () =>
        Boolean(
          key &&
          workspaceId &&
          proof &&
          reader?.client === client &&
          !signal?.aborted &&
          current.current?.key === key &&
          current.current.proof === proof &&
          current.current.epoch === connectionEpoch &&
          current.current.reader === reader &&
          isOnlineNow(connectionEpoch) &&
          isCurrent(proof)
        );
      if (!live() || !reader || !workspaceId || !memberId || !expectedUser || !expectedSession) {
        throw new ReadinessRetiredError();
      }
      const snapshot = await reader.read(
        {
          workspaceId,
          memberId,
          userId: expectedUser,
          sessionId: expectedSession,
        },
        signal,
        live
      );
      // A refusal is deliberately not swallowed; a replaced response never becomes private UI state.
      if (!live()) throw new ReadinessRetiredError();
      if (
        !snapshot?.actor ||
        snapshot.actor.workspaceId !== workspaceId ||
        snapshot.actor.memberId !== memberId ||
        snapshot.actor.userId !== expectedUser ||
        snapshot.actor.sessionId !== expectedSession
      ) {
        throw new ReadinessActorBindingError();
      }
      return snapshot.health;
    },
    [
      key,
      workspaceId,
      memberId,
      expectedUser,
      expectedSession,
      proof,
      isCurrent,
      isOnlineNow,
      connectionEpoch,
      client,
      reader,
    ]
  );

  if (!next) {
    return (
      <Screen testID="inbox-readiness-host-loading">
        {available ? <ReadinessLoading /> : <ReadinessUnavailable />}
      </Screen>
    );
  }
  return (
    <InboxReadinessScreen
      load={load}
      online={isOnline}
      available={available}
      connectionEpoch={readGeneration}
      onAccessLost={onAccessLost}
      ready={ready}
      scope={next}
    />
  );
}
