import { receiptHealthSchema, type ReceiptHealth } from '@repo/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useMemo, useRef } from 'react';

import type { ReadinessScope, ReceiptHealthLoader } from '../types';
import {
  ReadinessBindingError,
  ReadinessInvalidError,
  ReadinessRetiredError,
  isReadinessRefusal,
} from '../utils';
import type { ReadinessVisit } from './useReadinessVisit';

type Options = {
  scope: ReadinessScope;
  scopeKey: string;
  /**
   * Reads the snapshot. It is bound to the scope: the host must change `scope.clientRevision`
   * whenever it replaces the transport behind it, so the hook always calls the latest one for a scope.
   */
  load: ReceiptHealthLoader;
  visit: ReadinessVisit;
  /** Whether a read may start: permitted, scope complete, the app's session and workspace settled and the device online. */
  enabled: boolean;
  connectionEpoch?: number;
};

/** How many times one read may start over because the host replaced its loader while it was running. */
const MAX_LOADER_SWAPS = 2;

/** The live registration of read attempts: whether reads are allowed now, and which generation they belong to. */
type AttemptGate = { live: boolean; generation: number };

/**
 * Loads the readiness snapshot for one visit. The key holds the whole authorization scope and this
 * view, nothing is kept after it closes (gcTime 0), a refused read is never retried, and a result is
 * accepted only if its visit is still current, reads are still allowed, it is a valid snapshot and it
 * names this visit's workspace. When reads stop being allowed (not ready, refused, closed) every running
 * attempt is retired and cancelled and the cache is purged, so a late result can never show on recovery.
 * Retry and refresh go through `dispatch`, which does nothing for a retired render or a closed visit.
 */
export function useReceiptHealth({
  scope,
  scopeKey,
  load,
  visit,
  enabled,
  connectionEpoch = 0,
}: Options) {
  const queryClient = useQueryClient();
  const instance = useId();
  const queryKey = useMemo(
    () => ['inbox', 'setup', scopeKey, instance, connectionEpoch],
    [scopeKey, instance, connectionEpoch]
  );
  const live = enabled && !visit.refused;
  const gate = useRef<AttemptGate>({ live: false, generation: 0 });
  const loader = useRef(load);
  const registration = useRef<object | undefined>(undefined);
  const renderToken = {};

  useLayoutEffect(() => {
    loader.current = load;
    registration.current = renderToken;
    return () => {
      registration.current = undefined;
    };
  });
  // Leaving the allowed state retires running attempts and drops every cached byte before any recovery.
  useLayoutEffect(() => {
    const current = gate.current;
    const retire = () => {
      current.live = false;
      current.generation += 1;
      void queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.removeQueries({ queryKey, exact: true });
    };
    current.live = live;
    if (!live) retire();
    return retire;
  }, [live, queryClient, queryKey]);

  const query = useQuery<ReceiptHealth>({
    queryKey,
    enabled: live,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    networkMode: 'always',
    queryFn: async ({ signal }) => {
      const started = gate.current.generation;
      // True only while reads are allowed, this attempt was not retired and the visit is current.
      const isLive = () =>
        gate.current.live && gate.current.generation === started && visit.isCurrent();
      // Nothing is requested for an attempt that is not live.
      if (signal.aborted || !isLive()) throw new ReadinessRetiredError();
      try {
        // A result is accepted only from the loader that is still the host's current one. When the host
        // replaced it mid-read, the old result is discarded and the read is made again with the new loader.
        let used = loader.current;
        let health = await used(signal);
        for (let swaps = 0; loader.current !== used && swaps < MAX_LOADER_SWAPS; swaps += 1) {
          if (signal.aborted || !isLive()) throw new ReadinessRetiredError();
          used = loader.current;
          health = await used(signal);
        }
        // A late result of a retired attempt, closed visit, refused visit or replaced loader is dropped.
        if (signal.aborted || !isLive() || loader.current !== used)
          throw new ReadinessRetiredError();
        const parsed = receiptHealthSchema.safeParse(health);
        if (!parsed.success) throw new ReadinessInvalidError();
        if (parsed.data.workspaceId !== scope.workspaceId) throw new ReadinessBindingError();
        return parsed.data;
      } catch (error) {
        if (isReadinessRefusal(error)) visit.refuse();
        throw error;
      }
    },
  });

  const accessLost = visit.refused || isReadinessRefusal(query.error);

  /** Runs a read the person asked for, only while this render, reads and this visit are still the live ones. */
  const dispatch = () => {
    if (
      gate.current.live &&
      visit.isCurrent() &&
      !accessLost &&
      registration.current === renderToken
    ) {
      void query.refetch();
    }
  };
  return { query, accessLost, dispatch };
}
