import { ApiError, getWorkspaceWriteCapabilities, useApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';

// A refusal survives temporary session refresh/disable, but not a different authenticated scope or visit.
class Visit {
  private memberId?: string;
  private refusalError?: Error;
  private pendingReads = 0;

  get refusal() {
    return this.refusalError;
  }
  get pending() {
    return this.pendingReads;
  }
  beginRead() {
    this.pendingReads++;
  }
  finishRead() {
    this.pendingReads--;
  }
  refuse(error: Error) {
    this.refusalError = error;
  }
  bindMember(memberId: string) {
    if (this.memberId && this.memberId !== memberId) return false;
    this.memberId = memberId;
    return true;
  }
}
type Read = { value: WorkspaceWriteCapabilities; serial: number };
let nextAttemptId = 0;
class Attempt {
  readonly id = ++nextAttemptId;
  private reads = 0;
  private refreshes = 0;
  get readSerial() {
    return this.reads;
  }
  get refreshSerial() {
    return this.refreshes;
  }
  beginRead() {
    return ++this.reads;
  }
  beginRefresh() {
    return ++this.refreshes;
  }
}

/** Optional authoritative host connectivity. null means unavailable/offline; every recovery
 * must publish a new, never-reused generation. A native default-true onlineManager is not proof. */
export type CapabilityConnectionProof = {
  getSnapshot: () => number | null;
  subscribe: (notify: () => void) => () => void;
};

type Identity = {
  userId: string;
  sessionId: string;
  workspaceId: string;
  permissions: string;
};

type VisitBinding = {
  client: ReturnType<typeof useApiClient>;
  queryClient: ReturnType<typeof useQueryClient>;
  identity: Identity;
  visitId: string | number;
  visit: Visit;
};

type Registration = { visit: Visit; attempt: Attempt; controller: AbortController };

function sameIdentity(a: Identity | null, b: Identity | null) {
  return (
    a === b ||
    Boolean(
      a &&
      b &&
      a.userId === b.userId &&
      a.sessionId === b.sessionId &&
      a.workspaceId === b.workspaceId &&
      a.permissions === b.permissions
    )
  );
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function sessionIdentity(snapshot: unknown): { userId: string; sessionId: string } | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const { data, isPending, isRefetching, error } = snapshot as {
    data?: { user?: { id?: unknown }; session?: { id?: unknown; userId?: unknown } };
    isPending?: unknown;
    isRefetching?: unknown;
    error?: unknown;
  };
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  if (
    isPending ||
    isRefetching ||
    error ||
    !isNonBlank(userId) ||
    !isNonBlank(sessionId) ||
    data?.session?.userId !== userId
  )
    return null;
  return { userId, sessionId };
}

type SessionAtom = { get: () => unknown; listen: (notify: () => void) => () => void };
/** Better Auth's session atom is also used by the existing email OTP confirmation integration.
 * Read it imperatively when available, closing the event-to-render gap in actual consumers. */
function liveSessionAtom(): SessionAtom | undefined {
  const atom = authClient.$store?.atoms?.session as SessionAtom | undefined;
  return atom && typeof atom.get === 'function' && typeof atom.listen === 'function'
    ? atom
    : undefined;
}

const defaultConnectionSnapshot = () => 0;
const unavailableConnectionSnapshot = () => null;
const noSubscription = () => () => undefined;
const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);

function sessionIdentityKey(snapshot: unknown) {
  const scope = sessionIdentity(snapshot);
  return scope ? JSON.stringify([scope.userId, scope.sessionId]) : null;
}

function validConnectionGeneration(value: number | null): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function combineSignals(first: AbortSignal, second: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  first.addEventListener('abort', abort, { once: true });
  second.addEventListener('abort', abort, { once: true });
  if (first.aborted || second.aborted) abort();
  return {
    signal: controller.signal,
    dispose: () => {
      first.removeEventListener('abort', abort);
      second.removeEventListener('abort', abort);
    },
  };
}

/**
 * Reads the effective server gates for this visit only. The caller must supply a new visit id when
 * reopening a form without unmounting. A returned capability is not authorization to write.
 * Future private consumers may supply an authoritative host connection generation; unknown
 * connectivity then suppresses both proof and transport. No native connectivity is inferred here.
 */
export function useWorkspaceWriteCapabilities({
  enabled,
  visitId,
  connection,
  onAccessRefused,
}: {
  enabled: boolean;
  visitId: string | number;
  connection?: CapabilityConnectionProof;
  /** Captured by the admitted read; a real refusal can reach its enclosing visit even after this reader unmounts. */
  onAccessRefused?: (error: ApiError) => void;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  // TanStack Query pins its observer to the first client for this mount. A replaced provider
  // must remount the consumer (or restore the original client) before reads can resume.
  const [observerClient] = useState(() => queryClient);
  const { selectedWorkspace, isSelectionReady, selectionProof } = useWorkspaceContext();
  const session = authClient.useSession();
  const atom = liveSessionAtom();
  const workspaceId = selectedWorkspace?.id;
  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  const coherentSession = sessionIdentity(session);
  const observedIdentity =
    coherentSession &&
    isSelectionReady &&
    isNonBlank(workspaceId) &&
    permissionFingerprint !== undefined
      ? { ...coherentSession, workspaceId, permissions: permissionFingerprint }
      : null;

  // A transient null/loading snapshot must not forget an original actor's refusal or member binding.
  // A current nonempty identity, client or explicit visit id creates a separate binding. The
  // component-local registry also prevents A→B→A from resurrecting an earlier denied opening.
  const [confirmedIdentity, setConfirmedIdentity] = useState<Identity | null>(null);
  if (observedIdentity && !sameIdentity(observedIdentity, confirmedIdentity))
    setConfirmedIdentity(observedIdentity);
  const identity = observedIdentity ?? confirmedIdentity;
  const [bindings] = useState<VisitBinding[]>(() => []);
  const visit = useMemo(() => {
    if (!identity) return new Visit();
    const prior = bindings.find(
      (binding) =>
        binding.client === client &&
        binding.queryClient === queryClient &&
        binding.visitId === visitId &&
        sameIdentity(binding.identity, identity)
    );
    if (prior) return prior.visit;
    const next = new Visit();
    bindings.push({ client, queryClient, visitId, identity, visit: next });
    return next;
    // The scalar identity, not the allocated render object, defines the binding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    bindings,
    client,
    queryClient,
    visitId,
    identity?.userId,
    identity?.sessionId,
    identity?.workspaceId,
    identity?.permissions,
  ]);

  // The atom subscription ensures a stale hook render cannot repeatedly re-register a retired
  // attempt while the actual session is unsettled. Its snapshot contains only the two identity IDs.
  const subscribeSession = useMemo(
    () => (atom ? (onChange: () => void) => atom.listen(onChange) : noSubscription),
    [atom]
  );
  const liveSessionKey = useSyncExternalStore(
    subscribeSession,
    () => (atom ? sessionIdentityKey(atom.get()) : null),
    () => null
  );
  const actualSessionMatches =
    !atom ||
    (coherentSession !== null &&
      liveSessionKey === JSON.stringify([coherentSession.userId, coherentSession.sessionId]));
  const globalOnline = useSyncExternalStore(
    subscribeOnline,
    () => onlineManager.isOnline(),
    () => true
  );
  const connectionGeneration = useSyncExternalStore(
    connection?.subscribe ?? noSubscription,
    connection?.getSnapshot ?? defaultConnectionSnapshot,
    connection ? unavailableConnectionSnapshot : defaultConnectionSnapshot
  );
  const selectionReceipt = useSyncExternalStore(
    selectionProof?.subscribe ?? noSubscription,
    selectionProof?.getSnapshot ?? unavailableConnectionSnapshot,
    unavailableConnectionSnapshot
  );
  const selectionAuthority = selectionReceipt?.authority;
  const authorityMatches = Boolean(
    selectionAuthority &&
    observedIdentity &&
    selectionAuthority.userId === observedIdentity.userId &&
    selectionAuthority.sessionId === observedIdentity.sessionId &&
    selectionAuthority.client === client
  );
  const selectionMatches =
    !selectionProof ||
    (selectionReceipt !== null &&
      selectionReceipt.workspaceId === workspaceId &&
      selectionReceipt.permissionFingerprint === permissionFingerprint &&
      (!selectionAuthority || authorityMatches));
  // A caller requesting authoritative private host proof cannot fall back to the render-only
  // compatibility path or a standalone WorkspaceProvider with no canonical W30 session/client.
  const hasRequiredAuthority = !connection || Boolean(atom && selectionProof && authorityMatches);
  const ready = Boolean(
    enabled &&
    queryClient === observerClient &&
    observedIdentity &&
    actualSessionMatches &&
    selectionMatches &&
    hasRequiredAuthority &&
    globalOnline &&
    validConnectionGeneration(connectionGeneration)
  );
  const [retirementEpoch, retire] = useReducer((n: number) => n + 1, 0);
  const instanceId = useId();
  // Every readiness transition and synchronous retirement makes a unique cache identity.
  const attempt = useMemo<Attempt>(
    () => new Attempt(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- new cache identity for each active scope
    [
      visit,
      ready,
      connection,
      connectionGeneration,
      selectionProof,
      selectionReceipt,
      retirementEpoch,
    ]
  );
  const queryKey = ['workspace-write-capabilities', instanceId, attempt.id] as const;
  const [, notify] = useReducer((n: number) => n + 1, 0);
  const active = useRef<Registration | null>(null);

  function liveInputs() {
    if (
      !ready ||
      !observedIdentity ||
      !onlineManager.isOnline() ||
      (connection && connection.getSnapshot() !== connectionGeneration) ||
      (selectionProof && selectionProof.getSnapshot() !== selectionReceipt)
    )
      return false;
    if (atom) {
      const live = sessionIdentity(atom.get());
      if (
        !live ||
        live.sessionId !== observedIdentity.sessionId ||
        live.userId !== observedIdentity.userId
      )
        return false;
    }
    return true;
  }

  useLayoutEffect(() => {
    const registration = { visit, attempt, controller: new AbortController() };
    active.current = registration;
    // Abort synchronously at the actual auth/connection event, before a retained callback or
    // an async native cookie lookup can dispatch. Even a same-tick offline→online or auth ABA
    // publishes a new attempt after retirement.
    const check = () => {
      if (
        active.current === registration &&
        !registration.controller.signal.aborted &&
        ready &&
        !liveInputs()
      ) {
        registration.controller.abort();
        retire();
      }
    };
    const stopSession = atom?.listen(check);
    const stopConnection = connection?.subscribe(check);
    const stopSelection = selectionProof?.subscribe(check);
    const stopOnline = onlineManager.subscribe(check);
    check();
    return () => {
      registration.controller.abort();
      if (active.current === registration) active.current = null;
      stopSession?.();
      stopConnection?.();
      stopSelection?.();
      stopOnline();
    };
    // These are precisely the committed attempt inputs; ready/connection changes replace attempt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit, attempt, atom]);

  function registrationIsCurrent(registration: Registration | null): registration is Registration {
    return Boolean(
      registration &&
      active.current === registration &&
      registration.attempt === attempt &&
      !registration.controller.signal.aborted &&
      !visit.refusal &&
      liveInputs()
    );
  }

  const query = useQuery(
    {
      queryKey,
      enabled: ready && !visit.refusal,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      retryOnMount: false,
      networkMode: 'always',
      structuralSharing: false,
      placeholderData: undefined,
      queryFn: async ({ signal }): Promise<Read> => {
        const registration = active.current;
        if (!workspaceId || signal.aborted || !registrationIsCurrent(registration))
          throw new Error('Capability read unavailable.');
        const combined = combineSignals(signal, registration.controller.signal);
        const serial = attempt.beginRead();
        visit.beginRead();
        try {
          if (combined.signal.aborted || !registrationIsCurrent(registration))
            throw new Error('Capability read unavailable.');
          const value = await getWorkspaceWriteCapabilities(client, workspaceId, {
            signal: combined.signal,
          });
          if (
            combined.signal.aborted ||
            !registrationIsCurrent(registration) ||
            serial !== attempt.readSerial
          )
            throw new Error('Capability read superseded.');
          if (
            value.permissions.slice().sort().join(',') !== permissionFingerprint ||
            !visit.bindMember(value.memberId)
          ) {
            const error = new Error('Workspace capability scope changed.');
            visit.refuse(error);
            throw error;
          }
          return { value, serial };
        } catch (error) {
          // The transport may finish a 401 only after a session refresh. Retain the refusal in this
          // visit even if that refresh canceled its query. A replaced visit has a different latch.
          if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
            visit.refuse(error);
            // The enclosing visit may outlive this per-attempt capability reader. Relay only
            // the real HTTP refusal from this admitted request to its captured visit sink,
            // even after retirement; the sink itself owns its mount and scope lifetime.
            onAccessRefused?.(error);
          }
          throw error;
        } finally {
          combined.dispose();
          visit.finishRead();
          if (active.current?.visit === visit) notify();
        }
      },
    },
    observerClient
  );

  // Imperative checks use the live cache state, not the render snapshot a retained handler closed over.
  function current(): WorkspaceWriteCapabilities | null {
    if (!registrationIsCurrent(active.current) || visit.pending) return null;
    const state = queryClient.getQueryState<Read>(queryKey);
    return state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data?.serial === attempt.readSerial
      ? state.data.value
      : null;
  }

  /** Requests a fresh read. Returns no proof on superseding refresh, error, refusal or changed scope. */
  async function refresh(): Promise<WorkspaceWriteCapabilities | null> {
    if (!registrationIsCurrent(active.current)) return null;
    const priorRead = attempt.readSerial;
    const refreshSerial = attempt.beginRefresh();
    const response = await query.refetch({ cancelRefetch: true });
    if (
      refreshSerial !== attempt.refreshSerial ||
      !response.data ||
      response.data.serial <= priorRead
    )
      return null;
    return current() === response.data.value ? response.data.value : null;
  }

  // Render uses the subscribed query snapshot (never the imperative active-registration ref).
  // The per-visit controller is re-notified when any pending, including canceled, read settles.
  const capability =
    ready &&
    liveInputs() &&
    !visit.refusal &&
    !visit.pending &&
    query.isSuccess &&
    query.fetchStatus === 'idle' &&
    query.data?.serial === attempt.readSerial
      ? query.data.value
      : null;
  return {
    capability,
    canCreateOrder: capability?.canCreateOrder ?? false,
    canCreateProduct: capability?.canCreateProduct ?? false,
    canAdjustStock: capability?.canAdjustStock ?? false,
    isPending:
      ready && !visit.refusal && (query.isPending || query.isFetching || visit.pending > 0),
    error: visit.refusal ?? query.error,
    refresh,
    /** Recheck a returned proof immediately before acting; old, refreshed or unmounted proofs fail. */
    isCurrent: (proof: WorkspaceWriteCapabilities | null) => proof !== null && current() === proof,
  };
}
