import { INBOX_REFRESH_INTERVAL_MS } from './constants';
import type { InboxLifecyclePort, InboxRefreshTarget } from './types';

/** Coalesces refreshes for the exact registered targets of one mounted, authorized Inbox visit. */
export function createInboxRefreshCoordinator(
  port: InboxLifecyclePort,
  isVisitOpen: () => boolean
) {
  const targets = new Set<InboxRefreshTarget>();
  const flights = new Map<InboxRefreshTarget, object>();
  const listeners = new Set<() => void>();
  let mounted = false;
  let wasActive = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let queued: ReturnType<typeof setTimeout> | undefined;
  let forceQueued = false;
  let unsubscribe: (() => void) | undefined;

  // Reports the host's online proof independently from visibility, including while the screen is hidden.
  const isOnline = () => mounted && isVisitOpen() && port.read().online === true;

  // Read both live proofs at dispatch, rather than trusting a retained render or timer callback.
  const isActive = () => {
    const snapshot = port.read();
    return mounted && isVisitOpen() && snapshot.online === true && snapshot.visible === true;
  };

  // Stops timers and cancels only the currently registered exact reads, also retiring any held flight token.
  function pause() {
    if (timer !== undefined) clearInterval(timer);
    if (queued !== undefined) clearTimeout(queued);
    timer = undefined;
    queued = undefined;
    forceQueued = false;
    flights.clear();
    targets.forEach((target) => target.cancel());
  }

  // A refresh never cancels or replaces an existing flight; a later interval or focus will see the newest registration.
  function refresh(requestedAt: number | null = Date.now()) {
    if (!isActive()) return;
    for (const target of targets) {
      if (!isActive() || flights.has(target)) continue;
      const token = {};
      flights.set(target, token);
      // Invoke only while the exact registration and live proof are still valid, including at the deferred dispatch.
      void Promise.resolve()
        .then(async () => {
          if (!isActive() || !targets.has(target) || flights.get(target) !== token) return;
          await target.refresh(requestedAt);
        })
        .catch(() => {
          // Read errors and refusals are owned by their query/visit, never retried automatically here.
        })
        .finally(() => {
          if (flights.get(target) === token) flights.delete(target);
        });
    }
  }

  // Focus and reconnect often arrive together: a single zero-delay dispatch uses the latest committed reader set.
  function schedule(force = false) {
    if (!isActive()) return;
    forceQueued ||= force;
    if (queued !== undefined) return;
    const requestedAt = Date.now();
    queued = setTimeout(() => {
      queued = undefined;
      const force = forceQueued;
      forceQueued = false;
      refresh(force ? null : requestedAt);
    }, 0);
  }

  // Visibility or connectivity loss stops polling immediately. Only a new active stretch starts it again.
  function sync() {
    const active = isActive();
    if (active === wasActive) {
      listeners.forEach((listener) => listener());
      return;
    }
    wasActive = active;
    if (active) {
      schedule();
      timer = setInterval(refresh, INBOX_REFRESH_INTERVAL_MS);
    } else pause();
    listeners.forEach((listener) => listener());
  }

  return {
    isActive,
    isOnline,
    // Starts the visit's timers after mount and listens to actual authoritative host changes.
    start() {
      if (mounted) return;
      mounted = true;
      // Initial mounted queries perform their own first read. A later active stretch schedules a refresh.
      // Set the initial timer before subscribing: native subscriptions may notify immediately.
      wasActive = isActive();
      if (wasActive) timer = setInterval(refresh, INBOX_REFRESH_INTERVAL_MS);
      unsubscribe = port.subscribe(sync);
      listeners.forEach((listener) => listener());
    },
    // Retires all work before removing the listener, preventing retained callbacks from dispatching.
    stop() {
      mounted = false;
      wasActive = false;
      unsubscribe?.();
      unsubscribe = undefined;
      pause();
      listeners.forEach((listener) => listener());
    },
    sync,
    // A direct refresh is coalesced with a simultaneous focus or reconnect.
    requestRefresh: () => schedule(true),
    // Subscribe to the active proof so readers can avoid starting when hidden or offline.
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // Registers one exact reader generation and cancels only it at retirement.
    register(target: InboxRefreshTarget) {
      targets.add(target);
      return () => {
        targets.delete(target);
        flights.delete(target);
        target.cancel();
      };
    },
  };
}
