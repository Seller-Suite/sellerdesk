import { useApiClient } from '@repo/api-client';
import { orderCurrencySchema, type WorkspaceWriteCapabilities } from '@repo/contracts';
import {
  CreateOrderDraftScreen,
  type createOrderSubmission,
  type VerifyOrderWrite,
} from '@repo/orders';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { CreateOrderConnectionProof } from './createOrderEntry/types';

type HostProps = {
  // The owner keeps this coordinator across openings and issues a new ID for each visit.
  coordinator: ReturnType<typeof createOrderSubmission>;
  openId: string;
  onAccessLost: () => void;
  // Authoritative connection for dispatch. Unknown or offline never verifies a write.
  connection: CreateOrderConnectionProof;
};

// No editor or capability lookup until the authenticated workspace and picker permissions agree.
export function CreateOrderHost(props: HostProps) {
  const session = authClient.useSession();
  const { selectedWorkspace: workspace, isSelectionReady } = useWorkspaceContext();
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  if (
    !props.openId.trim() ||
    !isSelectionReady ||
    !workspace ||
    !workspace.id.trim() ||
    !sessionId?.trim() ||
    !userId?.trim() ||
    session.data?.session.userId !== userId ||
    session.isPending ||
    session.isRefetching ||
    session.error ||
    !workspace.permissions.includes('orders.create') ||
    !workspace.permissions.includes('orders.read') ||
    !workspace.permissions.includes('inbox.read') ||
    !workspace.permissions.includes('products.read')
  )
    return null;
  const identity = JSON.stringify([
    props.openId,
    sessionId,
    userId,
    workspace.id,
    [...workspace.permissions].sort(),
  ]);
  return (
    <OrderVisit
      key={identity}
      {...props}
      userId={userId}
      sessionId={sessionId}
      workspaceId={workspace.id}
    />
  );
}

// Hold the initial grant only while this screen locks its controls for its own verification.
// A background refresh, change of provider, or refusal retires the editor.
function OrderVisit({
  openId,
  coordinator,
  onAccessLost,
  connection,
  userId,
  sessionId,
  workspaceId,
}: HostProps & { userId: string; sessionId: string; workspaceId: string }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [owner] = useState(() => ({ client, queries, coordinator, connection }));
  const [closed, setClosed] = useState(false);
  const sameOwner =
    owner.client === client &&
    owner.queries === queries &&
    owner.coordinator === coordinator &&
    owner.connection === connection;
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getSnapshot() !== null,
    () => false
  );
  const read = useWorkspaceWriteCapabilities({
    enabled: sameOwner && !closed,
    visitId: openId,
    connection,
  });
  const [checking, setChecking] = useState<WorkspaceWriteCapabilities | null>(null);
  const live = useRef<typeof read | null>(null);
  useLayoutEffect(() => {
    live.current = read;
    return () => {
      live.current = null;
    };
  }, [read]);

  // Refresh through the current hook for every submit and retry. Pass its exact object through.
  const verifyWrite = useCallback<VerifyOrderWrite>(
    async (request) => {
      const source = live.current;
      const prior = source?.capability;
      if (
        !source ||
        !prior?.canCreateOrder ||
        !source.isCurrent(prior) ||
        request.signal.aborted ||
        request.client !== client ||
        request.memberId !== prior.memberId ||
        request.scope.workspaceId !== workspaceId ||
        request.scope.sessionId !== sessionId ||
        request.scope.userId !== userId ||
        request.scope.openId !== openId
      )
        return null;
      setChecking(prior);
      try {
        const proof = await source.refresh();
        if (
          request.signal.aborted ||
          !proof?.canCreateOrder ||
          proof.memberId !== prior.memberId ||
          proof.workspaceId !== workspaceId ||
          proof.currency !== prior.currency ||
          !source.isCurrent(proof)
        )
          return null;
        return {
          proof,
          client,
          signal: request.signal,
          isCurrent: (candidate) =>
            candidate === proof && !request.signal.aborted && source.isCurrent(proof),
        };
      } finally {
        setChecking(null);
      }
    },
    [client, workspaceId, userId, sessionId, openId]
  );

  // Notify once and prevent a successful background refetch from reviving denied access.
  const notified = useRef(false);
  const deny = useCallback(() => {
    if (notified.current) return;
    notified.current = true;
    setClosed(true);
    onAccessLost();
  }, [onAccessLost]);
  // While offline or re-reading, keep rendering the last permitted proof so the seller's private draft
  // survives a connection gap. It only keeps the screen up: every dispatch still needs a fresh verified proof.
  const [retained, setRetained] = useState<WorkspaceWriteCapabilities | null>(null);
  const fresh = read.capability ?? (read.isPending ? checking : null);
  const freshPermitted =
    sameOwner &&
    !read.error &&
    fresh?.canCreateOrder === true &&
    fresh.workspaceId === workspaceId &&
    orderCurrencySchema.safeParse(fresh.currency).success;
  // Derived state, set during render: remember the newest permitted proof for a later connection gap.
  if (fresh && freshPermitted && fresh !== retained) setRetained(fresh);
  const proof = fresh ?? (read.isPending || !online ? retained : null);
  const currency = orderCurrencySchema.safeParse(proof?.currency);
  const permitted =
    sameOwner &&
    !read.error &&
    proof?.canCreateOrder === true &&
    proof.workspaceId === workspaceId &&
    currency.success;
  useLayoutEffect(() => {
    // A lost connection is not a refusal; a settled read that no longer permits creation is.
    if (!sameOwner || read.error || (!read.isPending && online && !permitted)) deny();
  }, [sameOwner, read.error, read.isPending, online, permitted, deny]);
  if (closed || !permitted || !currency.success || !proof) return null;
  const scope = {
    sessionId,
    userId,
    workspaceId,
    openId,
    permissions: proof.permissions,
    currency: currency.data,
  };
  return (
    <CreateOrderDraftScreen
      open
      scope={scope}
      onAccessLost={deny}
      verifyWrite={verifyWrite}
      online={online}
      capability={{
        scope,
        orderWritesEnabled: true,
        client,
        coordinator,
        memberId: proof.memberId,
      }}
    />
  );
}
