import { getMemberManagement, useApiClient } from '@repo/api-client';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';

import { isPrivateReadRefusal, type PrivateReadVisit } from '@/providers/usePrivateReadVisit';

import type { MemberOpening } from '../types';
import { memberManagementKey } from '../utils';

const subscribeOnline = (notify: () => void) => onlineManager.subscribe(notify);
const readOnline = () => onlineManager.isOnline();
const serverOffline = () => false;

/** Loads the exact roster opening, aborting at a synchronous proof/connection retirement and
 * retaining a real refusal for the same mounted authenticated member even from a late response. */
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
  const mount = useId();
  const online = useSyncExternalStore(subscribeOnline, readOnline, serverOffline);
  const [epoch, retire] = useReducer((n: number) => n + 1, 0);
  const [attempt, setAttempt] = useState({ opening, epoch, online, ready, serial: 0 });
  const changed =
    attempt.opening !== opening ||
    attempt.epoch !== epoch ||
    attempt.online !== online ||
    attempt.ready !== ready;
  const serial = changed ? attempt.serial + 1 : attempt.serial;
  if (changed) setAttempt({ opening, epoch, online, ready, serial });
  const key = memberManagementKey(scopeKey, `${mount}:${serial}`);
  const active = useRef<{ serial: number; controller: AbortController } | null>(null);
  useLayoutEffect(() => {
    const registration = { serial, controller: new AbortController() };
    active.current = registration;
    const check = () => {
      if (active.current !== registration || registration.controller.signal.aborted) return;
      if (!ready || !onlineManager.isOnline() || !opening?.isCurrent() || !visit.isCurrent()) {
        registration.controller.abort();
        // Only a previously ready registration needs a new cache identity on an event.
        if (ready && opening && online && !visit.refused) retire();
      }
    };
    const stopProof = opening?.subscribe(check);
    const stopOnline = onlineManager.subscribe(check);
    return () => {
      registration.controller.abort();
      if (active.current === registration) active.current = null;
      stopProof?.();
      stopOnline();
      cache.removeQueries({
        queryKey: memberManagementKey(scopeKey, `${mount}:${serial}`),
        exact: true,
      });
    };
    // The attempt is a unique cache identity; visit remains the same refusal latch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cache, scopeKey, mount, serial, ready, opening, online]);

  // A denied refetch can retain previously successful data in TanStack Query. Remove it even
  // when the authority proof itself did not change and the observer would merely become disabled.
  useLayoutEffect(() => {
    if (visit.refused) {
      active.current?.controller.abort();
      cache.removeQueries({
        queryKey: memberManagementKey(scopeKey, `${mount}:${serial}`),
        exact: true,
      });
    }
  }, [cache, scopeKey, mount, serial, visit.refused]);

  /** Current exact opening signal; asynchronous cookie acquisition also receives this abort. */
  function currentSignal(): AbortSignal | undefined {
    const registration = active.current;
    return ready &&
      opening &&
      registration?.serial === serial &&
      !registration.controller.signal.aborted &&
      onlineManager.isOnline() &&
      visit.isCurrent() &&
      opening.isCurrent()
      ? registration.controller.signal
      : undefined;
  }

  const query = useQuery({
    queryKey: key,
    enabled: ready && opening !== null && online && !visit.refused,
    networkMode: 'always',
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    structuralSharing: false,
    queryFn: async ({ signal }) => {
      const live = currentSignal();
      if (!live || signal.aborted || !opening) throw new Error('Roster opening retired.');
      const controller = new AbortController();
      const abort = () => controller.abort();
      live.addEventListener('abort', abort, { once: true });
      signal.addEventListener('abort', abort, { once: true });
      try {
        if (live.aborted || signal.aborted || currentSignal() !== live)
          throw new Error('Roster opening retired.');
        const result = await getMemberManagement(client, workspaceId, {
          signal: controller.signal,
          expectedMemberId: opening.memberId,
        });
        if (result.currentMemberId !== opening.memberId || result.workspaceId !== workspaceId) {
          visit.refuse();
          throw new Error('Roster actor changed.');
        }
        if (controller.signal.aborted || currentSignal() !== live)
          throw new Error('Roster opening retired.');
        return result;
      } catch (error) {
        if (isPrivateReadRefusal(error)) visit.refuse();
        throw error;
      } finally {
        live.removeEventListener('abort', abort);
        signal.removeEventListener('abort', abort);
      }
    },
  });

  /** True only for the successful current response, not older data or a retained callback. */
  function current() {
    const state = cache.getQueryState(key);
    return Boolean(
      currentSignal() &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle' &&
      state.data === query.data
    );
  }
  /** Rechecks the exact failed query before an explicit retry, including after focus movement. */
  function mayRetry() {
    const state = cache.getQueryState(key);
    return Boolean(
      currentSignal() &&
      state?.status === 'error' &&
      state.fetchStatus === 'idle' &&
      state.error === query.error
    );
  }
  return {
    query,
    current,
    isActive: () => Boolean(currentSignal()),
    currentSignal,
    online,
    mayRetry,
  };
}
