import {
  getWorkspaceWriteCapabilities,
  useApiClient,
  type CustomerSegmentClient,
} from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { View } from 'react-native';
import { Button, Text } from '@repo/ui';

import { authClient } from '@/lib/authClient';
import { isPrivateReadRefusal } from '@/providers/usePrivateReadVisit';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import {
  createSegmentConnectivity,
  nextSegmentVisitId,
  segmentIdentity,
  segmentLatchFor,
  useSegmentRefusal,
  type SegmentLatch,
  type SegmentOnlineProof,
} from './access';
import { CUSTOMER_SEGMENT_MESSAGES } from './constants';
import { CustomerSegmentsScreen } from './customerSegmentsScreen';
import { createCustomerSegmentReader } from './reader';
import type { CustomerSegmentReader, CustomerSegmentScope } from './types';
import { canReadCustomerSegments, StaleSegmentRead } from './utils';

type Props = {
  /** Stable feature transport owned by the eventual root-client host, never an independently guessed auth session. */
  client: CustomerSegmentClient;
  /** A real, synchronous, settled online proof from the reviewed host; missing proof means unavailable. */
  onlineProof?: SegmentOnlineProof;
};

type ActorScope = Omit<CustomerSegmentScope, 'memberId'>;
type CapabilityAnswer = { capability: WorkspaceWriteCapabilities; epoch: number };

/** A neutral loading, inaccessible or offline message contains no customer, tag or count. */
function SegmentRouteNotice({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <View className="gap-3 p-4">
      <Text
        accessibilityRole={
          retry || message !== CUSTOMER_SEGMENT_MESSAGES.loading ? 'alert' : 'progressbar'
        }
        accessibilityLiveRegion="polite"
      >
        {message}
      </Text>
      {retry ? <Button label="Try again" onPress={retry} /> : null}
    </View>
  );
}

/** Reads a fresh current-actor capability only inside an online, registered opening, then checks the exact live proof on every segment request. */
function AuthorizedSegmentOpening({
  scope,
  reader,
  latch,
  onlineCurrent,
  onAccessLost,
}: {
  scope: ActorScope;
  reader: CustomerSegmentReader;
  latch: SegmentLatch;
  onlineCurrent: () => boolean;
  onAccessLost: () => void;
}) {
  const api = useApiClient();
  const queryClient = useQueryClient();
  const [id, setId] = useState(nextSegmentVisitId);
  const activeId = useRef(id);
  const [closed, setClosed] = useState(false);
  const closedNow = useRef(false);
  const key = useMemo(() => ['customer-segment-actor-proof', id] as const, [id]);
  const alive = useRef(false);
  const denied = useSegmentRefusal(latch, onAccessLost);
  useLayoutEffect(() => {
    if (denied) {
      void queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.removeQueries({ queryKey: key, exact: true });
    }
  }, [denied, key, queryClient]);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      void queryClient.cancelQueries({ queryKey: key, exact: true });
      queryClient.removeQueries({ queryKey: key, exact: true });
    };
  }, [queryClient, key]);
  // This guard is consulted immediately before actual transport and after a deferred reply, not only in render.
  const isLive = () =>
    alive.current &&
    activeId.current === id &&
    !closedNow.current &&
    !latch.isRefused() &&
    onlineCurrent();
  const closeMissingTag = () => {
    if (!isLive()) {
      latch.refuse();
      return;
    }
    closedNow.current = true;
    setClosed(true);
    void queryClient.cancelQueries({ queryKey: key, exact: true });
    queryClient.removeQueries({ queryKey: key, exact: true });
  };
  const reopen = () => {
    if (
      !alive.current ||
      !closedNow.current ||
      activeId.current !== id ||
      latch.isRefused() ||
      !onlineCurrent()
    )
      return;
    const nextId = nextSegmentVisitId();
    activeId.current = nextId;
    closedNow.current = false;
    setId(nextId);
    setClosed(false);
  };
  const query = useQuery({
    queryKey: key,
    enabled: !denied && !closed,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    networkMode: 'always',
    refetchOnReconnect: false,
    queryFn: async ({ signal }): Promise<CapabilityAnswer> => {
      if (!isLive() || signal.aborted) throw new StaleSegmentRead();
      try {
        const capability = await getWorkspaceWriteCapabilities(api, scope.workspaceId, { signal });
        if (!isLive() || signal.aborted) throw new StaleSegmentRead();
        if (
          capability.workspaceId.toLowerCase() !== scope.workspaceId.toLowerCase() ||
          !canReadCustomerSegments(capability.permissions) ||
          [...scope.permissions].sort().join(',') !==
            [...capability.permissions].sort().join(',') ||
          !latch.bindMember(capability.memberId)
        ) {
          latch.refuse();
          throw new StaleSegmentRead();
        }
        return { capability, epoch: nextSegmentVisitId() };
      } catch (error) {
        if (isPrivateReadRefusal(error)) latch.refuse();
        throw error;
      }
    },
  });
  if (denied || latch.isRefused())
    return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.forbidden} />;
  if (closed)
    return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.tagUnavailable} retry={reopen} />;
  if (query.isError)
    return (
      <SegmentRouteNotice
        message={CUSTOMER_SEGMENT_MESSAGES.proofFailed}
        retry={() => {
          if (isLive() && queryClient.getQueryState(key)?.fetchStatus === 'idle')
            void query.refetch({ cancelRefetch: false });
        }}
      />
    );
  if (!query.isSuccess || query.fetchStatus !== 'idle' || !onlineCurrent())
    return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.loading} />;
  const proof = query.data;
  // Only this exact settled proof, from this query, can authorize a child event or read. A background read
  // immediately invalidates retained callbacks even before React paints its loading state.
  const current = () => {
    const state = queryClient.getQueryState<CapabilityAnswer>(key);
    return (
      isLive() &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data === proof
    );
  };
  return (
    <CustomerSegmentsScreen
      scope={{ ...scope, memberId: proof.capability.memberId }}
      ready
      reader={reader}
      access={{ latch, epoch: proof.epoch, isCurrent: current, onOpeningLost: closeMissingTag }}
      onAccessLost={onAccessLost}
    />
  );
}

/**
 * Staged route for a settled coherent session, current workspace and actual transport, with a separate current
 * server member proof. Temporary readiness loss retires the read opening without forgetting the identity's denial.
 */
export function CustomerSegmentsRoute({ client, onlineProof }: Props) {
  const queryClient = useQueryClient();
  const api = useApiClient();
  const reader = useMemo(() => createCustomerSegmentReader(client), [client]);
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const sessionUserId = data?.session?.userId;
  const coherent =
    Boolean(userId?.trim()) && Boolean(sessionId?.trim()) && sessionUserId === userId;
  const ready = !isPending && !isRefetching && !error && isSelectionReady && coherent;
  const connectivity = useMemo(() => createSegmentConnectivity(onlineProof), [onlineProof]);
  const online = useSyncExternalStore(
    connectivity.subscribe,
    connectivity.read,
    connectivity.serverSnapshot
  );
  const refreshAuthorization = useCallback(() => {
    if (userId)
      void queryClient.invalidateQueries({
        queryKey: [...WORKSPACES_QUERY_KEY, userId],
        exact: true,
      });
  }, [queryClient, userId]);
  const scope: ActorScope | null =
    coherent && userId && sessionId && selectedWorkspace
      ? {
          userId,
          sessionId,
          clientRevision: 0,
          workspaceId: selectedWorkspace.id,
          permissions: selectedWorkspace.permissions,
        }
      : null;
  // Client identity and current cache are actual object identities, not a per-host revision counter that resets on remount.
  const identity = scope ? segmentIdentity(scope) : '';
  // The registry already returns the same latch for this exact identity and transports.
  const latch = segmentLatchFor(queryClient, api, client, identity);
  // The component key changes across transport, current cache or identity replacement, including A -> B -> A.
  const [binding, setBinding] = useState({
    api,
    client,
    queryClient,
    identity,
    onlineProof,
    generation: 0,
  });
  const changed =
    binding.api !== api ||
    binding.client !== client ||
    binding.queryClient !== queryClient ||
    binding.identity !== identity ||
    binding.onlineProof !== onlineProof;
  const generation = changed ? binding.generation + 1 : binding.generation;
  if (changed) setBinding({ api, client, queryClient, identity, onlineProof, generation });
  if (!ready) return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.loading} />;
  if (!scope) return <CustomerSegmentsScreen scope={null} ready reader={reader} />;
  if (!canReadCustomerSegments(scope.permissions))
    return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.forbidden} />;
  if (!onlineProof || !online.ready)
    return <SegmentRouteNotice message={CUSTOMER_SEGMENT_MESSAGES.offline} />;
  return (
    <AuthorizedSegmentOpening
      key={String(generation) + ':' + String(online.epoch)}
      scope={scope}
      reader={reader}
      latch={latch}
      onlineCurrent={() => connectivity.isCurrent(online)}
      onAccessLost={refreshAuthorization}
    />
  );
}
