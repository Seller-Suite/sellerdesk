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
  const next = refreshTail.then(() => (isCurrent() ? NetInfo.refresh() : undefined));
  refreshTail = next.catch(() => undefined);
  return next.finally(() => {
    pendingRefreshes -= 1;
  });
}

type Feed = {
  generation: number;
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

  return {
    fetch: async () => (current ? ((await read(current)) ?? UNKNOWN) : UNKNOWN),
    subscribe: (listener) => {
      const prior = current;
      if (prior) {
        retire(prior);
        prior.release?.();
        prior.release = undefined;
      }
      const feed: Feed = { generation: 0 };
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
            listener({
              isConnected: state.isConnected === false ? false : null,
              isServiceReachable: null,
            });
            return;
          }
          if (pendingRefreshes > 0) return;
          // A link change invalidates its prior proof immediately, then earns a new service proof.
          listener({ isConnected: true, isServiceReachable: null });
          void read(feed, state).then((result) => {
            if (result && current === feed) listener(result);
          });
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
