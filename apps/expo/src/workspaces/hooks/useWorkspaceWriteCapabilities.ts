import { ApiError, getWorkspaceWriteCapabilities, useApiClient } from '@repo/api-client';
import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';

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

/**
 * Reads the effective server gates for this visit only. The caller must supply a new visit id when
 * reopening a form without unmounting. A returned capability is not authorization to write.
 */
export function useWorkspaceWriteCapabilities({
  enabled,
  visitId,
}: {
  enabled: boolean;
  visitId: string | number;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  // TanStack Query pins its observer to the first client for this mount. A replaced provider
  // must remount the consumer (or restore the original client) before reads can resume.
  const [observerClient] = useState(() => queryClient);
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const session = authClient.useSession();
  const workspaceId = selectedWorkspace?.id;
  const userId = session.data?.user.id;
  const sessionId = session.data?.session.id;
  const sessionUserId = session.data?.session.userId;
  const permissionFingerprint = selectedWorkspace?.permissions.slice().sort().join(',');
  // The identity is bound by these dependencies, not by reusable cache data or a fabricated member id.
  const visit = useMemo<Visit>(
    () => new Visit(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- scope identity, not values read by the factory
    [
      client,
      queryClient,
      sessionId,
      sessionUserId,
      userId,
      workspaceId,
      permissionFingerprint,
      visitId,
    ]
  );
  const ready = Boolean(
    enabled &&
    queryClient === observerClient &&
    isSelectionReady &&
    workspaceId &&
    permissionFingerprint !== undefined &&
    userId &&
    sessionId &&
    sessionUserId === userId &&
    !session.isPending &&
    !session.isRefetching &&
    !session.error
  );
  const instanceId = useId();
  // Unique even across A→B→A and disable/re-enable; session identifiers are not stored in cache keys.
  const attempt = useMemo<Attempt>(
    () => new Attempt(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- new cache identity for each active scope
    [visit, ready]
  );
  const queryKey = ['workspace-write-capabilities', instanceId, attempt.id] as const;
  const [, notify] = useReducer((n: number) => n + 1, 0);
  const active = useRef<{ visit: Visit; attempt: Attempt } | null>(null);
  useLayoutEffect(() => {
    active.current = { visit, attempt };
    return () => {
      active.current = null;
    };
  }, [visit, attempt]);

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
        const serial = attempt.beginRead();
        visit.beginRead();
        try {
          if (!workspaceId || !ready || visit.refusal)
            throw new Error('Capability read unavailable.');
          const value = await getWorkspaceWriteCapabilities(client, workspaceId, { signal });
          if (signal.aborted || visit.refusal) throw new Error('Capability read superseded.');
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
          if (error instanceof ApiError && [401, 403, 404].includes(error.status))
            visit.refuse(error);
          throw error;
        } finally {
          visit.finishRead();
          if (active.current?.visit === visit) notify();
        }
      },
    },
    observerClient
  );

  // Imperative checks use the live cache state, not the render snapshot a retained handler closed over.
  function current(): WorkspaceWriteCapabilities | null {
    if (!ready || visit.refusal || visit.pending || active.current?.attempt !== attempt)
      return null;
    const state = queryClient.getQueryState<Read>(queryKey);
    return state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data?.serial === attempt.readSerial
      ? state.data.value
      : null;
  }

  /** Requests a fresh read. Returns no proof on superseding refresh, error, refusal or changed scope. */
  async function refresh(): Promise<WorkspaceWriteCapabilities | null> {
    if (!ready || visit.refusal || active.current?.attempt !== attempt) return null;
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
