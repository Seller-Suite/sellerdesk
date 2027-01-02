import {
  getActorBoundMemberManagement,
  MemberManagementScopeMismatch,
  useApiClient,
} from '@repo/api-client';
import { onlineManager, skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useReducer, useState, useSyncExternalStore } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type { MemberOpening } from '../types';
import { memberManagementKey, memberManagementScopeKey } from '../utils';

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const readOnline = () => onlineManager.isOnline();
const unavailable = () => false;
const noSubscription = () => () => undefined;
const noLifetime = () => null;
const inactiveKey = ['workspace-member-management-inactive'] as const;
let serial = 0;
type Lifetime = Readonly<{ id: string; controller: AbortController }>;
function createRosterLifetime() {
  let active: Lifetime | null = null;
  const listeners = new Set<() => void>();
  function publish(next: Lifetime | null) {
    active = next;
    [...listeners].forEach((listener) => listener());
  }
  return {
    getSnapshot: () => active,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate() {
      active?.controller.abort();
      const next = Object.freeze({ id: `roster-${++serial}`, controller: new AbortController() });
      publish(next);
      return next;
    },
    retire(lifetime: Lifetime) {
      lifetime.controller.abort();
      if (active === lifetime) publish(null);
    },
    isCurrent(lifetime: Lifetime) {
      return active === lifetime && !lifetime.controller.signal.aborted;
    },
  };
}

/** One exact committed reader lifetime and private cache. A same-auth refusal remains owned by
 * the screen visit, while root/focus/connection/capability retirement invalidates all callbacks. */
export function useMemberManagement({
  scopeKey,
  workspaceId,
  ready,
  visit,
  opening,
}: {
  scopeKey: string;
  workspaceId: string;
  ready: boolean;
  visit: PrivateReadVisit;
  opening: MemberOpening | null;
}) {
  const client = useApiClient();
  const cache = useQueryClient();
  const online = useSyncExternalStore(subscribeOnline, readOnline, unavailable);
  const openingReady = useSyncExternalStore(
    opening?.subscribe ?? noSubscription,
    () => opening?.isCurrent() === true,
    unavailable
  );
  const [owner] = useState(createRosterLifetime);
  const lifetime = useSyncExternalStore(owner.subscribe, owner.getSnapshot, noLifetime);
  const [retryEpoch, renew] = useReducer((n: number) => n + 1, 0);
  const { isCurrent: visitCurrent, refuse } = visit;
  const allowed = ready && openingReady && online && !visit.refused && opening !== null;
  useLayoutEffect(() => {
    if (!allowed || !opening) return;
    const registration = owner.activate();
    const retire = () => {
      owner.retire(registration);
      cache.removeQueries({
        queryKey: memberManagementKey(scopeKey, registration.id),
        exact: true,
      });
    };
    const check = () => {
      if (
        owner.isCurrent(registration) &&
        (!opening.isCurrent() || !visitCurrent() || !onlineManager.isOnline())
      )
        retire();
    };
    const stopProof = opening.subscribe(check);
    const stopOnline = onlineManager.subscribe(check);
    check();
    return () => {
      retire();
      stopProof();
      stopOnline();
    };
    // retryEpoch admits a new read lease for an explicitly authorized fresh retry.
  }, [allowed, opening, owner, cache, scopeKey, visitCurrent, retryEpoch]);
  const enabled = allowed && lifetime !== null;
  const key = enabled && lifetime ? memberManagementKey(scopeKey, lifetime.id) : inactiveKey;
  function currentSignal() {
    return lifetime &&
      owner.isCurrent(lifetime) &&
      ready &&
      opening?.isCurrent() &&
      visitCurrent() &&
      onlineManager.isOnline()
      ? lifetime.controller.signal
      : undefined;
  }
  const query = useQuery({
    queryKey: key,
    enabled,
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    gcTime: 0,
    structuralSharing: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: enabled
      ? async ({ signal }) => {
          const live = currentSignal();
          if (!live || signal.aborted || !opening) throw new Error('Roster opening retired.');
          const controller = new AbortController();
          const abort = () => controller.abort();
          for (const source of [live, signal]) {
            source.addEventListener('abort', abort, { once: true });
            if (source.aborted) abort();
          }
          const isCurrent = () => !controller.signal.aborted && currentSignal() === live;
          try {
            if (!isCurrent()) throw new Error('Roster opening retired.');
            const result = await getActorBoundMemberManagement(
              { client, workspaceId, expectedMemberId: opening.memberId, isCurrent },
              controller.signal
            );
            if (!isCurrent()) throw new Error('Roster opening retired.');
            return result;
          } catch (error) {
            if (isPrivateReadRefusal(error) || error instanceof MemberManagementScopeMismatch) {
              // A genuine late refusal of the original same-auth visit retires its successor read too.
              refuse();
              const active = owner.getSnapshot();
              if (active) owner.retire(active);
              cache.removeQueries({ queryKey: memberManagementScopeKey(scopeKey) });
            }
            throw error;
          } finally {
            for (const source of [live, signal]) source.removeEventListener('abort', abort);
          }
        }
      : skipToken,
  });
  function current() {
    const state = cache.getQueryState(key);
    return Boolean(
      currentSignal() &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      !state.isInvalidated &&
      state.data === query.data
    );
  }
  function mayRetry() {
    const state = cache.getQueryState(key);
    return Boolean(
      currentSignal() &&
      state?.status === 'error' &&
      state.fetchStatus === 'idle' &&
      state.error === query.error
    );
  }
  function retry() {
    if (!mayRetry() || !lifetime) return;
    owner.retire(lifetime);
    cache.removeQueries({ queryKey: key, exact: true });
    renew();
  }
  return {
    query,
    current,
    isActive: () => Boolean(currentSignal()),
    currentSignal,
    online,
    mayRetry,
    retry,
    visible:
      enabled &&
      query.isSuccess &&
      query.fetchStatus === 'idle' &&
      cache.getQueryState(key)?.isInvalidated === false,
  };
}
