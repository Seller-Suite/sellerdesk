import { useApiClient } from '@repo/api-client';
import { orderCurrencySchema, type WorkspaceWriteCapabilities } from '@repo/contracts';
import {
  CreateOrderDraftScreen,
  type createOrderSubmission,
  type VerifyOrderWrite,
} from '@repo/orders';
import { useQueryClient } from '@tanstack/react-query';
import { Text } from '@repo/ui';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import type { CreateOrderConnectionProof } from './createOrderEntry/types';
import { ManualOrderRecoveryGate } from './createOrderEntry/manualOrderRecoveryGate';
import { createRegisteredOrderCoordinator } from './createOrderEntry/registeredOrderCoordinator';
import type { createRegisteredOrderDispatch } from './createOrderEntry/registeredOrderDispatch';

type RegisteredRecovery = {
  dispatch: ReturnType<typeof createRegisteredOrderDispatch>;
  onRefreshOrders: () => void;
  isNewWriteAvailable?: () => boolean;
  refreshFresh?: (
    prior: WorkspaceWriteCapabilities,
    refresh: () => Promise<WorkspaceWriteCapabilities | null>,
    isCurrent: (proof: WorkspaceWriteCapabilities) => boolean,
    purpose: 'dispatch' | 'resolve'
  ) => Promise<WorkspaceWriteCapabilities | null>;
};

type HostProps = {
  // The owner keeps this coordinator across openings and issues a new ID for each visit.
  coordinator: ReturnType<typeof createOrderSubmission>;
  openId: string;
  onAccessLost: () => void;
  // Authoritative connection for dispatch. Unknown or offline never verifies a write.
  connection: CreateOrderConnectionProof;
  registeredRecovery?: RegisteredRecovery;
};

// No editor or capability lookup until the authenticated workspace and picker permissions agree.
export function CreateOrderHost(props: HostProps) {
  const session = authClient.useSession();
  const { selectedWorkspace: workspace, isSelectionReady } = useWorkspaceContext();
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  if (
    (props.registeredRecovery && !props.registeredRecovery.dispatch.isCurrent()) ||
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
  registeredRecovery,
}: HostProps & { userId: string; sessionId: string; workspaceId: string }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const [owner] = useState(() => ({
    client,
    queries,
    coordinator,
    connection,
    registeredRecovery,
  }));
  const [closed, setClosed] = useState(false);
  const sameOwner =
    owner.client === client &&
    owner.queries === queries &&
    owner.coordinator === coordinator &&
    owner.connection === connection &&
    owner.registeredRecovery === registeredRecovery;
  const online = useSyncExternalStore(
    connection.subscribe,
    () => connection.getSnapshot() !== null,
    () => false
  );
  const read = useWorkspaceWriteCapabilities({
    enabled:
      sameOwner && !closed && (!registeredRecovery || registeredRecovery.dispatch.isCurrent()),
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
        (registeredRecovery && !registeredRecovery.dispatch.isCurrent()) ||
        (request.action === 'submit' && registeredRecovery?.isNewWriteAvailable?.() === false) ||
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
        const proof = registeredRecovery?.refreshFresh
          ? await registeredRecovery.refreshFresh(
              prior,
              source.refresh,
              source.isCurrent,
              request.action === 'submit' ? 'dispatch' : 'resolve'
            )
          : await source.refresh();
        if (
          (registeredRecovery && !registeredRecovery.dispatch.isCurrent()) ||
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
    [client, workspaceId, userId, sessionId, openId, registeredRecovery]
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
    (fresh?.canCreateOrder === true ||
      (!!registeredRecovery && fresh?.permissions.includes('orders.create'))) &&
    fresh.workspaceId === workspaceId &&
    orderCurrencySchema.safeParse(fresh.currency).success;
  // Derived state, set during render: remember the newest permitted proof for a later connection gap.
  if (fresh && freshPermitted && fresh !== retained) setRetained(fresh);
  const proof = fresh ?? (read.isPending || !online ? retained : null);
  const currency = orderCurrencySchema.safeParse(proof?.currency);
  const permitted =
    sameOwner &&
    !read.error &&
    (proof?.canCreateOrder === true ||
      (!!registeredRecovery && proof?.permissions.includes('orders.create'))) &&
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
  const newWriteAvailable =
    proof.canCreateOrder && (registeredRecovery?.isNewWriteAvailable?.() ?? true);
  const draft = newWriteAvailable ? (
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
        registeredRecovery: !!registeredRecovery,
      }}
    />
  ) : (
    <Text accessibilityRole="alert">
      New order creation is unavailable. Earlier requests may still be checked.
    </Text>
  );
  if (!registeredRecovery) return draft;
  if (
    !registeredRecovery.dispatch.matchesScope({
      userId,
      sessionId,
      workspaceId,
      memberId: proof.memberId,
    })
  )
    return null;
  return (
    <ManualOrderRecoveryGate
      dispatch={registeredRecovery.dispatch}
      onRefreshOrders={registeredRecovery.onRefreshOrders}
      verifyRecovery={async (signal) => {
        const source = live.current;
        const prior = source?.capability;
        if (
          !source ||
          !prior ||
          !source.isCurrent(prior) ||
          !registeredRecovery.dispatch.matchesScope({
            userId,
            sessionId,
            workspaceId,
            memberId: prior.memberId,
          }) ||
          !prior.permissions.includes('orders.create') ||
          signal.aborted
        )
          return null;
        setChecking(prior);
        try {
          const fresh = registeredRecovery.refreshFresh
            ? await registeredRecovery.refreshFresh(
                prior,
                source.refresh,
                source.isCurrent,
                'resolve'
              )
            : await source.refresh();
          if (
            !fresh ||
            signal.aborted ||
            !source.isCurrent(fresh) ||
            fresh.memberId !== prior.memberId ||
            fresh.workspaceId !== workspaceId ||
            fresh.currency !== prior.currency ||
            !fresh.permissions.includes('orders.create') ||
            !registeredRecovery.dispatch.matchesScope({
              userId,
              sessionId,
              workspaceId,
              memberId: fresh.memberId,
            })
          )
            return null;
          return {
            signal,
            isCurrent: () =>
              !signal.aborted &&
              source.isCurrent(fresh) &&
              registeredRecovery.dispatch.matchesScope({
                userId,
                sessionId,
                workspaceId,
                memberId: fresh.memberId,
              }),
          };
        } finally {
          setChecking(null);
        }
      }}
    >
      {draft}
    </ManualOrderRecoveryGate>
  );
}

/** Staged entry point: explicit registered dispatch is required; no legacy coordinator exists here. */
export function RegisteredManualOrderHost({
  recovery,
  ...props
}: Omit<HostProps, 'coordinator' | 'registeredRecovery'> & { recovery: RegisteredRecovery }) {
  const coordinator = useMemo(
    () => createRegisteredOrderCoordinator(recovery.dispatch),
    [recovery.dispatch]
  );
  return <CreateOrderHost {...props} coordinator={coordinator} registeredRecovery={recovery} />;
}
