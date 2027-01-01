import { ApiError } from '@repo/api-client';
import {
  isAssignmentResultForRequest,
  type AssignConversationResult,
  type ConversationAssignment,
  type Permission,
} from '@repo/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { ASSIGNMENT_API_ERRORS } from './constants';
import { AssignmentResponseMismatch, StaleAssignmentRequest } from './errors';
import type { AssigneeRow, InboxAssignmentApi } from './types';
import { isAssignmentRefusal, type AssignmentVisit } from './useAssignmentVisit';
import { assignableMembersQueryKey, assignmentQueryKey, buildAssigneeRows } from './utils';

/** One change to send: the chosen row, the revision on screen when it was chosen, and the opening it was chosen in. */
type ChangeRequest = {
  row: AssigneeRow;
  expectedAssignmentRevision: number;
  generation: number;
};

/** What the latest committed render shows; every press, retry and close is checked against it at the moment it acts. */
type AmbiguousRecovery = { generation: number; assignmentUpdates: number; memberUpdates: number };

type CommittedState = {
  generation: number;
  isOpen: boolean;
  ready: boolean;
  enabled: boolean;
  canChange: boolean;
  accessLost: boolean;
  hasError: boolean;
  isRefreshing: boolean;
  revision: number | null;
  rows: readonly AssigneeRow[];
};

type UseConversationAssignmentOptions = {
  api: InboxAssignmentApi;
  workspaceId: string;
  conversationId: string;
  currentMemberId: string;
  /** Identifies the session, client, workspace, permissions and conversation this hook was mounted for. */
  scopeKey: string;
  /** The caller's permissions in this workspace; the server still decides. */
  permissions: readonly Permission[];
  /** False while the session or workspace selection is still settling or is being refreshed. */
  ready: boolean;
  /** Loads only while the sheet is open, so a closed sheet makes no request. */
  isOpen: boolean;
  visit: AssignmentVisit;
  onChanged?: (result: AssignConversationResult) => void;
  onClose: () => void;
};

// Loads the conversation's assignment and the assignable members for one open visit, and exposes one guarded change that always names
// the assignment revision the caller saw. Nothing is cached beyond the visit. Every press, retry, close and network step carries the
// generation of the opening it came from and is checked against the latest committed render, so a handler retained from an earlier
// opening, readiness period or revision can neither send a request nor record a result.
export function useConversationAssignment({
  api,
  workspaceId,
  conversationId,
  currentMemberId,
  scopeKey,
  permissions,
  ready,
  isOpen,
  visit,
  onChanged,
  onClose,
}: UseConversationAssignmentOptions) {
  const queryClient = useQueryClient();
  const instance = useId();
  const scope = useMemo(() => ({ workspaceId, conversationId }), [workspaceId, conversationId]);
  const keyParts = useMemo(() => ({ ...scope, scopeKey, instance }), [scope, scopeKey, instance]);
  const assignmentKey = useMemo(() => assignmentQueryKey(keyParts), [keyParts]);
  const membersKey = useMemo(() => assignableMembersQueryKey(keyParts), [keyParts]);
  const canRead = permissions.includes('inbox.read');
  const mayReply = permissions.includes('inbox.reply');
  const enabled = isOpen && ready && canRead && !visit.refused;

  // The generation moves every time the sheet opens, closes, becomes ready or unready, or is refused, and is part of what a render
  // captures, so a closure from an earlier period can never be mistaken for the current one.
  const epochKey = `${isOpen}|${ready}|${visit.refused}`;
  const [epoch, setEpoch] = useState({ key: epochKey, id: 0 });
  const generation = epoch.key === epochKey ? epoch.id : epoch.id + 1;
  if (epoch.key !== epochKey) setEpoch({ key: epochKey, id: generation });

  const committed = useRef<CommittedState | null>(null);
  const live = useRef<{
    onChanged: typeof onChanged;
    onClose: () => void;
    accessLost: boolean;
  } | null>(null);
  const inFlight = useRef(false);
  const recovery = useRef<AmbiguousRecovery | null>(null);
  const [recoveryState, setRecoveryState] = useState<AmbiguousRecovery | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Reports whether a read started in `readGeneration` may still run or be used: the same committed opening, open, ready and not refused.
  const isReadCurrent = (readGeneration: number) => {
    const latest = committed.current;
    return (
      latest !== null &&
      latest.generation === readGeneration &&
      latest.enabled &&
      !latest.accessLost &&
      visit.isCurrent()
    );
  };

  // The assignment and the team are re-read on every open; neither is kept once the sheet closes (gcTime 0, no retry, no paused replay).
  const assignmentQuery = useQuery({
    queryKey: assignmentKey,
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!isReadCurrent(generation)) throw new StaleAssignmentRequest();
      try {
        const assignment = await api.getAssignment(scope, { signal });
        if (!isReadCurrent(generation)) throw new StaleAssignmentRequest();
        if (assignment.conversationId.toLowerCase() !== conversationId.toLowerCase()) {
          throw new AssignmentResponseMismatch();
        }
        return assignment;
      } catch (error) {
        if (isAssignmentRefusal(error) && isReadCurrent(generation)) visit.refuse();
        throw error;
      }
    },
  });
  const membersQuery = useQuery({
    queryKey: membersKey,
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!isReadCurrent(generation)) throw new StaleAssignmentRequest();
      try {
        const members = await api.listAssignableMembers(workspaceId, { signal });
        if (!isReadCurrent(generation)) throw new StaleAssignmentRequest();
        return members;
      } catch (error) {
        if (isAssignmentRefusal(error) && isReadCurrent(generation)) visit.refuse();
        throw error;
      }
    },
  });

  const accessLost =
    visit.refused ||
    !canRead ||
    isAssignmentRefusal(assignmentQuery.error) ||
    isAssignmentRefusal(membersQuery.error);
  const canChange = ready && !accessLost && mayReply;
  const hasError = assignmentQuery.isError || membersQuery.isError;
  const recoveryPending = Boolean(
    recoveryState &&
    recoveryState.generation === generation &&
    !(
      assignmentQuery.isSuccess &&
      membersQuery.isSuccess &&
      assignmentQuery.fetchStatus === 'idle' &&
      membersQuery.fetchStatus === 'idle' &&
      (queryClient.getQueryState(assignmentKey)?.dataUpdateCount ?? 0) >
        recoveryState.assignmentUpdates &&
      (queryClient.getQueryState(membersKey)?.dataUpdateCount ?? 0) > recoveryState.memberUpdates
    )
  );
  const isRefreshing = assignmentQuery.isFetching || membersQuery.isFetching || recoveryPending;
  const seen = assignmentQuery.data;
  // Nothing loaded is ever shown unless this very render is open, ready, coherent and unrefused: a cached roster or assignment can
  // outlive a readiness change by a render, and the layout effect that drops it runs only after that render was produced.
  const isActive = enabled && !accessLost;
  const rows: AssigneeRow[] = useMemo(
    () =>
      isActive && !hasError && seen && membersQuery.data
        ? buildAssigneeRows(membersQuery.data, seen.assigneeMemberId, currentMemberId)
        : [],
    [isActive, hasError, seen, membersQuery.data, currentMemberId]
  );

  // Publishes what this render shows before any effect, request or press can run; cleared when the sheet unmounts.
  useLayoutEffect(() => {
    committed.current = {
      generation,
      isOpen,
      ready,
      enabled,
      canChange,
      accessLost,
      hasError,
      isRefreshing,
      revision: seen ? seen.assignmentRevision : null,
      rows,
    };
    live.current = { onChanged, onClose, accessLost };
    // Clear the synchronous barrier only after a committed render has both fresh
    // authoritative reads, or this generation has definitively retired.
    if (
      recovery.current &&
      (recovery.current.generation !== generation ||
        (recovery.current === recoveryState && !recoveryPending))
    ) {
      recovery.current = null;
    }
  });
  useLayoutEffect(
    () => () => {
      committed.current = null;
      live.current = null;
    },
    []
  );

  // Drops this visit's cache and any failed save when the sheet closes, access is lost, the scope settles away, or the sheet unmounts.
  const dropVisit = useCallback(() => {
    void queryClient.cancelQueries({ queryKey: assignmentKey, exact: true });
    void queryClient.cancelQueries({ queryKey: membersKey, exact: true });
    queryClient.removeQueries({ queryKey: assignmentKey, exact: true });
    queryClient.removeQueries({ queryKey: membersKey, exact: true });
  }, [queryClient, assignmentKey, membersKey]);

  // Read the live query-core state as well as the last committed UI. A refetch
  // can begin synchronously before its observer has committed isRefreshing.
  const queriesSettled = () =>
    [assignmentKey, membersKey].every((key) => {
      const current = queryClient.getQueryState(key);
      return (
        current?.status === 'success' && current.fetchStatus === 'idle' && !current.isInvalidated
      );
    });

  // Reports whether a chosen row may still be sent right now: the same committed opening, open, ready, coherent, changeable, with the
  // revision and the row exactly as they were when it was chosen.
  const isChangeCurrent = (request: ChangeRequest) => {
    const latest = committed.current;
    if (!latest || !visit.isCurrent()) return false;
    if (recovery.current?.generation === request.generation) return false;
    if (latest.generation !== request.generation || !latest.enabled || !latest.canChange)
      return false;
    if (latest.accessLost || latest.hasError || latest.isRefreshing || !queriesSettled())
      return false;
    if (latest.revision !== request.expectedAssignmentRevision) return false;
    return latest.rows.some(
      (row) =>
        row.key === request.row.key &&
        row.memberId === request.row.memberId &&
        !row.selected &&
        !row.isUnavailable
    );
  };

  // The save itself. It re-checks the committed sheet immediately before the network (so a request that waited, was paused or was
  // retained can never be sent late), sends once with no retry and no paused replay, and refuses an answer that is not about this
  // request. Its handlers live on the mutation, so they still run after the sheet was closed or reset; each re-checks the scope.
  const mutation = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async (request: ChangeRequest) => {
      if (!isChangeCurrent(request)) throw new StaleAssignmentRequest();
      const input = {
        assigneeMemberId: request.row.memberId,
        expectedAssignmentRevision: request.expectedAssignmentRevision,
      };
      const result = await api.changeAssignment(scope, input);
      if (!isAssignmentResultForRequest({ conversationId, ...input }, result)) {
        throw new AssignmentResponseMismatch();
      }
      return result;
    },
    onSuccess: (result, request) => {
      const latest = live.current;
      const state = committed.current;
      if (!latest || !state || !visit.isCurrent() || latest.accessLost) return;
      // Nothing is trusted while the session is not verified: no data, no callback, no read. A new verified ready period reads again.
      if (!state.ready) return;
      const isCoherentOpening =
        state.generation === request.generation &&
        state.enabled &&
        !state.accessLost &&
        !state.hasError &&
        !state.isRefreshing &&
        state.revision !== null;
      if (isCoherentOpening) {
        if (!queriesSettled()) {
          void queryClient.invalidateQueries({ queryKey: assignmentKey, exact: true });
          return;
        }
        // A delayed successful change may be older than a read already committed
        // by another writer. Never regress the authoritative revision or close
        // as if the returned assignee were still current.
        const current = queryClient.getQueryData<ConversationAssignment>(assignmentKey);
        if (
          (state.revision !== null && state.revision > result.assignmentRevision) ||
          (current &&
            (current.assignmentRevision > result.assignmentRevision ||
              (current.assignmentRevision === result.assignmentRevision &&
                current.assigneeMemberId !== result.assigneeMemberId)))
        ) {
          void queryClient.invalidateQueries({ queryKey: assignmentKey, exact: true });
          return;
        }
        const assignment: ConversationAssignment = {
          conversationId: result.conversationId,
          assigneeMemberId: result.assigneeMemberId,
          assignmentRevision: result.assignmentRevision,
        };
        queryClient.setQueryData(assignmentKey, assignment);
        latest.onChanged?.(result);
        latest.onClose();
        return;
      }
      // A verified but refreshing/newer opening may only learn that its data is
      // stale. A read begun before this commit cannot be assumed to include it.
      // Re-read rather than applying the retired result or closing a different opening.
      if (state.enabled && !state.accessLost) {
        void queryClient.invalidateQueries({ queryKey: assignmentKey, exact: true });
      }
    },
    onError: (error, request) => {
      if (error instanceof StaleAssignmentRequest) return;
      const state = committed.current;
      if (!live.current || !visit.isCurrent() || !state || state.generation !== request.generation)
        return;
      if (isAssignmentRefusal(error)) {
        visit.refuse();
        return;
      }
      // A transport/5xx/malformed response may follow a committed assignment. Install
      // this synchronous barrier *before* invalidating queries and before onSettled
      // releases inFlight. A retained old callback cannot race the React commit.
      if (
        error instanceof AssignmentResponseMismatch ||
        !(error instanceof ApiError) ||
        error.status >= 500
      ) {
        const pending: AmbiguousRecovery = {
          generation: request.generation,
          assignmentUpdates: queryClient.getQueryState(assignmentKey)?.dataUpdateCount ?? 0,
          memberUpdates: queryClient.getQueryState(membersKey)?.dataUpdateCount ?? 0,
        };
        recovery.current = pending;
        setRecoveryState(pending);
        void queryClient.invalidateQueries({ queryKey: assignmentKey, exact: true });
        void queryClient.invalidateQueries({ queryKey: membersKey, exact: true });
        return;
      }
      if (error.code === ASSIGNMENT_API_ERRORS.CONFLICT) {
        void queryClient.invalidateQueries({ queryKey: assignmentKey, exact: true });
      }
      if (error.code === ASSIGNMENT_API_ERRORS.ASSIGNEE_UNAVAILABLE) {
        void queryClient.invalidateQueries({ queryKey: membersKey, exact: true });
      }
    },
    onSettled: () => {
      inFlight.current = false;
      setIsSaving(false);
    },
  });
  const { reset: resetMutation } = mutation;
  useLayoutEffect(() => {
    if (enabled) return;
    dropVisit();
    resetMutation();
  }, [enabled, dropVisit, resetMutation]);
  useLayoutEffect(() => {
    if (accessLost) dropVisit();
  }, [accessLost, dropVisit]);
  useLayoutEffect(() => dropVisit, [dropVisit]);

  // Chooses one row. It is bound to the opening and the revision of the render that produced it, accepts nothing while a save is in
  // flight (the flag is set synchronously, before anything is sent), and does nothing unless that exact row is still choosable.
  const assign = (row: AssigneeRow) => {
    const request: ChangeRequest | null =
      seen === undefined
        ? null
        : { row, expectedAssignmentRevision: seen.assignmentRevision, generation };
    if (!request || inFlight.current || !isChangeCurrent(request)) return;
    inFlight.current = true;
    setIsSaving(true);
    mutation.reset();
    mutation.mutate(request);
  };

  // Reloads both lists, but only for the opening that produced this handler and only while it is still open, ready and unrefused.
  const retryLoad = () => {
    if (!isReadCurrent(generation)) return;
    void assignmentQuery.refetch();
    void membersQuery.refetch();
  };

  // Closes the sheet only for the opening that produced this handler, so a retained control cannot dismiss a later opening.
  const requestClose = () => {
    const state = committed.current;
    if (!live.current || !state || state.generation !== generation || !state.isOpen) return;
    live.current.onClose();
  };

  const isLoading =
    !accessLost && (!enabled || assignmentQuery.isPending || membersQuery.isPending);
  return {
    rows,
    accessLost,
    isActive,
    canChange,
    isLoading,
    hasLoadError: isActive && !isLoading && hasError,
    // A refresh in flight could be about to replace the handler the caller sees, so choices wait for it.
    isRefreshing: isActive && isRefreshing,
    isSaving: isActive && isSaving,
    saveError:
      !isActive || mutation.error instanceof StaleAssignmentRequest ? null : mutation.error,
    retryLoad,
    assign,
    requestClose,
  };
}
