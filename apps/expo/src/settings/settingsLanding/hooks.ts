import type { WorkspaceWriteCapabilities } from '@repo/contracts';
import { useQueryClient } from '@tanstack/react-query';
import type { Href } from 'expo-router';
import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import type { LiveSettingsScope, SettingsLandingActorProof, SettingsLandingEntry } from './types';
import { isSettingsOpenAllowed } from './utils';

/**
 * Reads the canonical proof as an external-store snapshot, not a cached authorization flag.
 * A proof whose imperative registration has not committed yet is false initially; React rechecks
 * the snapshot after subscribing/committing. Query-cache updates (including refetch and refusal)
 * notify the same subscription without creating a new query or request.
 */
export function useCurrentSettingsMember(
  candidate: WorkspaceWriteCapabilities | null,
  actorProof: SettingsLandingActorProof | undefined
) {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (notify: () => void) => {
      // An actual parent capability observer may register a new cache entry during render.
      // Defer UI notification until after that render; destination handlers still inspect the
      // authoritative proof synchronously and never rely on this notification for authorization.
      let active = true;
      let scheduled = false;
      const unsubscribe = queryClient.getQueryCache().subscribe(() => {
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (active) notify();
        });
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
    [queryClient]
  );
  const read = () => candidate !== null && actorProof?.isCurrent(candidate) === true;
  const current = useSyncExternalStore(subscribe, read, () => false);
  return current ? candidate : null;
}

/**
 * Returns the function the rows call to open a destination. It belongs to one mounted visit: that visit's layout effect marks it
 * live and records the scope and the destinations it offers, and its cleanup (unmount, scope change, loading, refusal) retires
 * both for good. A press is refused unless the visit is still live, the screen's committed scope is still the scope of the render
 * that made the callback, and the destination is still offered, so a callback kept from an older render or an earlier visit
 * (including the same scope returning after a gap) can never navigate.
 */
export function useGuardedSettingsOpen(
  scopeKey: string,
  entries: readonly SettingsLandingEntry[],
  getCommittedScopeKey: () => string | undefined,
  navigate: (href: Href) => void,
  isDestinationCurrent: (href: Href) => boolean = () => false
) {
  const isVisitLive = useRef(false);
  const liveScope = useRef<LiveSettingsScope | undefined>(undefined);
  const committedRender = useRef<object | undefined>(undefined);
  const renderToken = {};

  // Runs after every commit so the offered destinations are exactly the committed ones; its cleanup retires them first.
  useLayoutEffect(() => {
    isVisitLive.current = true;
    committedRender.current = renderToken;
    liveScope.current = { scopeKey, hrefs: entries.map((entry) => entry.href) };
    return () => {
      isVisitLive.current = false;
      committedRender.current = undefined;
      liveScope.current = undefined;
    };
  });

  /** Opens one destination on top of the landing when, and only when, this press is still current. */
  return function openSettingsDestination(href: Href): boolean {
    const isAllowed =
      committedRender.current === renderToken &&
      isSettingsOpenAllowed({
        visitLive: isVisitLive.current,
        pressedScopeKey: scopeKey,
        committedScopeKey: getCommittedScopeKey(),
        liveScope: liveScope.current,
        href,
      }) &&
      isDestinationCurrent(href);
    if (isAllowed) {
      // Consume this render before navigation: a second same-tick press cannot push another route.
      committedRender.current = undefined;
      navigate(href);
    }
    return isAllowed;
  };
}
