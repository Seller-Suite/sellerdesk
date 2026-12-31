import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';

import { createServiceHealthProbe, type HealthProbeOptions } from './serviceHealth';
import type { ConnectivityPort, ConnectivityReading } from './types';

const UNKNOWN: ConnectivityReading = { isConnected: null, isServiceReachable: null };
let configured = false;
// SDK fetch() may be cached; refresh() coalesces. Serial forced reads never reuse an earlier foreground's request.
let refreshTail: Promise<unknown> = Promise.resolve();
let pendingRefreshes = 0;

function refreshLink(isCurrent: () => boolean) {
  pendingRefreshes += 1;
  const next = refreshTail
    .then(() => (isCurrent() ? NetInfo.refresh() : undefined))
    .finally(() => {
      pendingRefreshes -= 1;
    });
  refreshTail = next.catch(() => undefined);
  return next;
}

type Feed = {
  generation: number;
  reconnectAfterRetire: boolean;
  recovering: boolean;
  controller?: AbortController;
  release?: () => void;
};

/** Staged native link + first-party service port. No polling; foreground, explicit retry, or link events only. */
export function createNetInfoConnectivityPort(
  apiUrl: string,
  options: HealthProbeOptions = {}
): ConnectivityPort {
  if (!configured) {
    // iOS 12.0.1 doesn't supply native internet reachability; disable the SDK's external probe.
    NetInfo.configure({ useNativeReachability: true, reachabilityShouldRun: () => false });
    configured = true;
  }
  const probe = createServiceHealthProbe(apiUrl, options);
  let current: Feed | undefined;

  function retire(feed: Feed) {
    feed.generation += 1;
    feed.reconnectAfterRetire = false;
    feed.controller?.abort();
    feed.controller = undefined;
  }

  async function read(feed: Feed, event?: NetInfoState): Promise<ConnectivityReading | undefined> {
    retire(feed);
    const generation = feed.generation;
    const isCurrent = () => current === feed && feed.generation === generation;
    const controller = new AbortController();
    feed.controller = controller;
    try {
      const state = event ?? (await refreshLink(isCurrent));
      if (!state || !isCurrent()) return undefined;
      if (state.isConnected !== true)
        return {
          isConnected: state.isConnected === false ? false : null,
          isServiceReachable: null,
        };
      const reachable = await probe(controller.signal);
      return isCurrent() ? { isConnected: true, isServiceReachable: reachable } : undefined;
    } catch {
      return isCurrent() ? UNKNOWN : undefined;
    } finally {
      if (isCurrent()) feed.controller = undefined;
    }
  }

  // read() checks generation before returning; the continuation must check again
  // because a newer offline event can run between resolution and delivery.
  async function readAndDeliver(
    feed: Feed,
    listener: (reading: ConnectivityReading) => void,
    event?: NetInfoState
  ) {
    const pending = read(feed, event);
    const generation = feed.generation;
    const result = await pending;
    if (result && current === feed && feed.generation === generation) listener(result);
  }

  // A positive event after a newer negative retired a pending SDK refresh is a
  // trigger only, not proof. Wait for the serialized queue, then force exactly one
  // fresh read of the still-current feed. Own recovery broadcasts cannot recurse.
  async function recoverAfterRefresh(
    feed: Feed,
    listener: (reading: ConnectivityReading) => void,
    generation: number
  ) {
    while (pendingRefreshes > 0) await refreshTail;
    if (current !== feed || feed.generation !== generation || feed.recovering) return;
    feed.recovering = true;
    try {
      await readAndDeliver(feed, listener);
    } finally {
      feed.recovering = false;
    }
  }

  return {
    fetch: async () => (current ? ((await read(current)) ?? UNKNOWN) : UNKNOWN),
    subscribe: (listener) => {
      const prior = current;
      if (prior) {
        retire(prior);
        prior.release?.();
        prior.release = undefined;
      }
      const feed: Feed = { generation: 0, reconnectAfterRetire: false, recovering: false };
      current = feed;
      let first = true;
      try {
        feed.release = NetInfo.addEventListener((state) => {
          if (current !== feed) return;
          const positive = state.isConnected === true;
          // Cached positive or an old refresh's positive broadcast cannot start a successor check.
          if (first) {
            first = false;
            if (positive) return;
          }
          if (!positive) {
            retire(feed);
            // Only a negative that retired an outstanding SDK refresh can earn
            // a deferred reconnect check; not another cycle from our own recovery.
            feed.reconnectAfterRetire = pendingRefreshes > 0 && !feed.recovering;
            listener({
              isConnected: state.isConnected === false ? false : null,
              isServiceReachable: null,
            });
            return;
          }
          if (pendingRefreshes > 0) {
            if (feed.reconnectAfterRetire && !feed.recovering) {
              feed.reconnectAfterRetire = false;
              void recoverAfterRefresh(feed, listener, feed.generation);
            }
            return;
          }
          // A link change invalidates its prior proof immediately, then earns a new service proof.
          listener({ isConnected: true, isServiceReachable: null });
          void readAndDeliver(feed, listener, state);
        });
      } catch (error) {
        current = undefined;
        retire(feed);
        throw error;
      }
      return () => {
        if (current === feed) current = undefined;
        retire(feed);
        feed.release?.();
        feed.release = undefined;
      };
    },
  };
}
