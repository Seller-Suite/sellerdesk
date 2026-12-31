import { listWorkspaces, useApiClient, type ApiError } from '@repo/api-client';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  useWorkspaceSelectionHost,
  useWorkspaceSelectionSettled,
} from '@/shell/workspaceSelectionHost';

import { WORKSPACES_QUERY_KEY } from '../constants';

import type { WorkspacesResult } from './types';
import {
  createRetiredRefetchResult,
  isWorkspaceListRefusal,
  StaleWorkspaceListError,
} from './utils';

/**
 * Who this hook serves and which visit it is in. The auth generation changes with the user, the api client or a different defined
 * session id; a visit is one stretch of one auth generation during which reading is allowed or not, so it also changes whenever
 * readiness does. A refusal belongs to the auth generation, a trusted list to the visit.
 */
type ListOwner = {
  userId: string | undefined;
  /** The last session id the host named; a missing id (session loading) is not a change of session. */
  sessionId: string | undefined;
  client: unknown;
  isActive: boolean;
  authGeneration: number;
  visit: number;
  refusal: ApiError | null;
  /** Which denial the refusal is, so a retry that began before a newer denial can never lift it. */
  refusalSequence: number;
  /** The visit whose own read (or the create flow's published workspace) filled the cache, so only that visit may show it. */
  trustedVisit: number | null;
};

/** What the committed render says is live, read by every read, refetch and cache event that outlives the render that made it. */
type LiveVisit = { visit: number; authGeneration: number; isActive: boolean };

/**
 * Loads the workspaces the signed-in user actively belongs to. The key stays ['workspaces', userId] and the data stays
 * WorkspaceListItem[] for the create flow and the shell, so the visit is tracked beside the key, not in it. A read only runs for a
 * known user, never under the shared ['workspaces', undefined] key. Under a selection host it also reads only while the host names a
 * settled, coherent session, so a pending, refetching, failed or mismatched session retires the list in the same render as the selection.
 *
 * Every such change starts a new visit: the cached list is cleared before anything can read it, a read in flight is aborted, and the
 * list is shown only once that visit has itself read (or the create flow has published into it), so a list cached by an earlier visit,
 * a disabled stretch or another client is never shown, not even for a render. A read checks that its visit is still live before
 * it sends anything and again when the answer arrives; the exposed refetch does the same, so a retired or held-over caller sends nothing.
 * A 401 or 403 latches for the auth generation, even when it arrives after readiness changed: the cache is cleared, no list is returned,
 * nothing refetches by itself and a transient readiness change does not lift it; only refetch() or a new sign-in does. Other failures
 * keep the last list so a network blip does not drop the seller out of their workspace. A retry lifts the refusal only when its own
 * answer is a successful list, for the same visit and auth generation, and no newer denial arrived while it ran; a failed, aborted
 * or stale retry leaves it latched. The signed-in user is remembered through a snapshot that is missing only because the session is
 * being re-read, so that gap is not a sign-out: the same user coming back keeps the same auth generation and any refusal on it,
 * while a settled sign-out or a different user starts a new one.
 */
export function useWorkspaces({
  enabled,
  userId,
}: {
  enabled: boolean;
  userId?: string;
}): WorkspacesResult {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const host = useWorkspaceSelectionHost();
  const sessionId = host?.sessionId;
  // Without a host (no session binding supplied) the list is bound to the user alone; with one, it needs a named, settled session too.
  const isSessionSettled = useWorkspaceSelectionSettled();
  const hasCoherentSession = host === null || (sessionId !== undefined && isSessionSettled);
  const isActive = enabled && Boolean(userId) && hasCoherentSession;
  // A snapshot with no user while the session is unsettled is a gap in reading, not a sign-out; the confirmed actor persists through it.
  const queryKey = [...WORKSPACES_QUERY_KEY, userId];
  const keySignature = JSON.stringify(queryKey);

  // Adjusting state during render makes the new visit visible to this very render and to nothing older.
  const [owner, setOwner] = useState<ListOwner>({
    userId,
    sessionId,
    client,
    isActive,
    authGeneration: 0,
    visit: 0,
    refusal: null,
    refusalSequence: 0,
    trustedVisit: null,
  });
  const isIdentityGap =
    userId === undefined && host !== null && !isSessionSettled && owner.userId !== undefined;
  const actorId = isIdentityGap ? owner.userId : userId;
  const isSameSession =
    sessionId === undefined || owner.sessionId === undefined || sessionId === owner.sessionId;
  const isAuthChanged = owner.userId !== actorId || owner.client !== client || !isSameSession;
  let { authGeneration, visit, refusal } = owner;
  if (isAuthChanged || owner.isActive !== isActive) {
    visit += 1;
    if (isAuthChanged) {
      authGeneration += 1;
      refusal = null;
    }
    setOwner({
      userId: actorId,
      sessionId: sessionId ?? owner.sessionId,
      client,
      isActive,
      authGeneration,
      visit,
      refusal,
      refusalSequence: owner.refusalSequence,
      trustedVisit: null,
    });
  }
  const { trustedVisit } = visit === owner.visit ? owner : { trustedVisit: null };

  // The committed visit; unmounting retires everything that still holds an earlier one.
  const liveVisitRef = useRef<LiveVisit | null>(null);
  useLayoutEffect(() => {
    liveVisitRef.current = { visit, authGeneration, isActive };
    return () => {
      liveVisitRef.current = null;
    };
  }, [visit, authGeneration, isActive]);
  // Set at once when a denial is latched (before any render), so a success that lands after it is never trusted over it.
  const deniedRef = useRef({ isDenied: false, sequence: 0 });
  // A new sign-in starts with no denial on record.
  useLayoutEffect(() => {
    deniedRef.current = { isDenied: false, sequence: deniedRef.current.sequence };
    retryingRef.current = null;
  }, [authGeneration]);
  /** True while the given visit is the committed one and may read. */
  const isVisitLive = useCallback(
    (candidate: number) =>
      liveVisitRef.current?.visit === candidate && liveVisitRef.current.isActive,
    []
  );
  // Set while an explicit retry runs, so its answer is trusted although the refusal it may lift is still on record; it names the
  // denial it began under, and a newer denial makes it stale.
  const retryingRef = useRef<{ visit: number; sequence: number } | null>(null);

  // Starting a visit clears whatever the key holds (a list cached by an earlier visit, stretch or client) before any read can see it,
  // and leaving it clears and aborts again. While the visit lives, only its own successes (its reads or the create flow's published
  // workspace) are trusted; a write that lands while it is inactive or refused, or after it ended, is cleared at once.
  useLayoutEffect(() => {
    const cache = queryClient.getQueryCache();
    const retiredKey = JSON.parse(keySignature) as unknown[];
    const keyHash = hashKey(retiredKey);
    const clearEntry = () => cache.find({ queryKey: retiredKey, exact: true })?.reset();
    clearEntry();
    const unsubscribe = cache.subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query.queryHash !== keyHash) return;
      const live = liveVisitRef.current;
      const denied = deniedRef.current;
      const retrying = retryingRef.current;
      const mayTrust =
        live?.visit === visit &&
        live.isActive &&
        (!denied.isDenied || (retrying?.visit === visit && retrying.sequence === denied.sequence));
      if (!mayTrust) {
        clearEntry();
        return;
      }
      setOwner((current) =>
        current.visit === visit && current.trustedVisit !== visit
          ? { ...current, trustedVisit: visit }
          : current
      );
    });
    return () => {
      unsubscribe();
      clearEntry();
    };
  }, [queryClient, keySignature, visit]);

  // A refusal clears the cached list so no later reader of the key can see it.
  useLayoutEffect(() => {
    if (!refusal) return;
    queryClient
      .getQueryCache()
      .find({ queryKey: JSON.parse(keySignature) as unknown[], exact: true })
      ?.reset();
  }, [queryClient, refusal, keySignature]);

  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      // Nothing is sent for a visit that is no longer live, however this read came to be started.
      if (!isVisitLive(visit)) throw new StaleWorkspaceListError();
      try {
        const workspaces = await listWorkspaces(client, { signal });
        if (!isVisitLive(visit)) throw new StaleWorkspaceListError();
        return workspaces;
      } catch (error) {
        // A refusal for the auth generation still in force latches even if the visit has since changed, so a late denial is not lost;
        // a refusal for another user, session or client is dropped with its visit.
        if (
          isWorkspaceListRefusal(error) &&
          liveVisitRef.current?.authGeneration === authGeneration
        ) {
          const sequence = deniedRef.current.sequence + 1;
          deniedRef.current = { isDenied: true, sequence };
          retryingRef.current = null;
          setOwner((current) =>
            current.authGeneration === authGeneration
              ? { ...current, refusal: error, refusalSequence: sequence }
              : current
          );
        }
        if (!isVisitLive(visit)) throw new StaleWorkspaceListError();
        throw error;
      }
    },
    enabled: isActive && refusal === null,
  });
  const { refetch: refetchQuery } = query;

  // A visit that starts active reads afresh through the observer (joining a read it has already begun), using this render's client,
  // even when nothing about the key or the enabled flag changed for the observer.
  useEffect(() => {
    if (isActive && refusal === null) void refetchQuery({ cancelRefetch: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new visit reads again; a refusal is lifted by refetch() itself
  }, [visit, refetchQuery]);

  /** Reads again for the visit that handed this out; a retired visit sends nothing, and a refusal is lifted once the read settles without it. */
  const refetch = useCallback(async () => {
    if (!isVisitLive(visit)) return createRetiredRefetchResult();
    const startedSequence = deniedRef.current.sequence;
    const attempt = { visit, sequence: startedSequence };
    retryingRef.current = attempt;
    try {
      const result = await refetchQuery();
      // Only a successful list, for this visit and auth generation, and no newer denial meanwhile, releases the refusal.
      const isReleased =
        result.isSuccess &&
        result.data !== undefined &&
        isVisitLive(visit) &&
        liveVisitRef.current?.authGeneration === authGeneration &&
        deniedRef.current.sequence === startedSequence;
      if (isReleased) {
        deniedRef.current = { isDenied: false, sequence: startedSequence };
        setOwner((current) =>
          current.authGeneration === authGeneration &&
          current.visit === visit &&
          current.refusalSequence === startedSequence
            ? { ...current, refusal: null }
            : current
        );
      }
      return result;
    } finally {
      if (retryingRef.current === attempt) retryingRef.current = null;
    }
  }, [authGeneration, isVisitLive, refetchQuery, visit]);

  if (!isActive) {
    return {
      data: undefined,
      error: null,
      status: 'pending',
      isPending: true,
      isError: false,
      isSuccess: false,
      isFetching: false,
      refetch,
    };
  }
  if (refusal) {
    return {
      data: undefined,
      error: refusal,
      status: 'error',
      isPending: false,
      isError: true,
      isSuccess: false,
      isFetching: query.isFetching,
      refetch,
    };
  }
  if (trustedVisit !== visit) {
    // Whatever the cache holds was not read or published in this visit, so it is not shown; a failure of this visit's own read is.
    return {
      data: undefined,
      error: query.isError ? query.error : null,
      status: query.isError ? 'error' : 'pending',
      isPending: !query.isError,
      isError: query.isError,
      isSuccess: false,
      isFetching: query.isFetching,
      refetch,
    };
  }
  return {
    data: query.data,
    error: query.error,
    status: query.status,
    isPending: query.isPending,
    isError: query.isError,
    isSuccess: query.isSuccess,
    isFetching: query.isFetching,
    refetch,
  };
}
