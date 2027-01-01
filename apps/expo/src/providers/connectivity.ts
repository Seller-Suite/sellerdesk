import { onlineManager } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import type {
  ConnectivityMonitor,
  ConnectivityPort,
  ConnectivityReading,
  ConnectivityStatus,
  NativeConnectionProof,
} from './types';

// Turns a port reading into a status; anything missing, malformed or undecided is unknown so the gate stays closed.
export function toConnectivityStatus(reading: unknown): ConnectivityStatus {
  if (typeof reading !== 'object' || reading === null) return 'unknown';
  const { isConnected, isServiceReachable } = reading as Partial<ConnectivityReading>;
  if (isConnected === false) return 'offline';
  if (isServiceReachable === false) return 'offline';
  if (isConnected === true && isServiceReachable === true) return 'online';
  return 'unknown';
}

// Running monitors, oldest first. The newest one owns the app-wide onlineManager, so overlapping mounts cannot undo each other.
const runningMonitors: ConnectivityMonitor[] = [];
const changeMonitorOwnership = new WeakMap<ConnectivityMonitor, (owns: boolean) => void>();
let lastOwner: ConnectivityMonitor | undefined;

function currentOwner() {
  return runningMonitors[runningMonitors.length - 1];
}

// Writes the owning monitor's status to onlineManager; with no monitor running it restores TanStack's default of online.
function syncOnlineManager() {
  const owner = currentOwner();
  if (owner !== lastOwner) {
    const previous = lastOwner;
    lastOwner = owner;
    if (previous) changeMonitorOwnership.get(previous)?.(false);
    if (owner && currentOwner() === owner) changeMonitorOwnership.get(owner)?.(true);
  }
  const active = currentOwner();
  onlineManager.setOnline(active ? active.getStatus() === 'online' : true);
}

// Tracks connectivity for the native app. Every status is applied only when it is the newest information: a read is dropped
// if another read, an event, a background transition or a stop happened after it began.
export function createConnectivityMonitor(port: ConnectivityPort): ConnectivityMonitor {
  const listeners = new Set<() => void>();
  const proofListeners = new Set<() => void>();
  let proofGeneration = 0;
  let proofSnapshot: number | null = null;
  const proof: NativeConnectionProof = Object.freeze({
    getSnapshot: () => proofSnapshot,
    subscribe: (listener) => {
      proofListeners.add(listener);
      return () => {
        proofListeners.delete(listener);
      };
    },
  });
  function publishProof(next: number | null) {
    if (next === proofSnapshot) return;
    proofSnapshot = next;
    proofListeners.forEach((listener) => listener());
  }
  const retireProof = () => publishProof(null);
  let status: ConnectivityStatus = 'unknown';
  let generation = 0;
  let runId = 0;
  let isRunning = false;
  let isForeground = false;
  let feedGeneration = 0;
  let feedReady = false;
  let unsubscribePort: (() => void) | undefined;

  // Stores a new status, mirrors it to onlineManager and tells subscribers when it changed.
  function applyStatus(next: ConnectivityStatus) {
    const changed = next !== status;
    status = next;
    // No previously positive generation survives a new reading, loss or a different owner.
    // Publish retirement before broadcasting the app-wide online state.
    if (next === 'online' && isRunning && isForeground && currentOwner() === monitor)
      publishProof(++proofGeneration);
    else retireProof();
    syncOnlineManager();
    if (changed) listeners.forEach((listener) => listener());
  }

  // Reads the network once and applies the answer only if nothing newer happened meanwhile; a failed read means unknown.
  function refresh() {
    if (!isRunning || !isForeground || currentOwner() !== monitor) return;
    // The explicit retry can recreate a temporarily failed subscription. beginForeground()
    // calls refresh only after the new feed has subscribed successfully.
    if (!feedReady) {
      beginForeground();
      return;
    }
    const readGeneration = ++generation;
    // A new check cannot use an earlier successful service proof while its answer is outstanding.
    applyStatus('unknown');
    const readRun = runId;
    const isCurrent = () =>
      currentOwner() === monitor && readRun === runId && readGeneration === generation;
    new Promise<ConnectivityReading>((resolve) => resolve(port.fetch())).then(
      (reading) => {
        if (isCurrent()) applyStatus(toConnectivityStatus(reading));
      },
      () => {
        if (isCurrent()) applyStatus('unknown');
      }
    );
  }

  // Retire the feed before releasing it. A queued callback cannot affect a later foreground visit.
  function releaseFeed() {
    feedGeneration += 1;
    feedReady = false;
    const release = unsubscribePort;
    unsubscribePort = undefined;
    try {
      release?.();
    } catch {
      // A failing cleanup must not block retirement.
    }
  }

  function beginForeground() {
    if (!isRunning || !isForeground || currentOwner() !== monitor) return;
    const run = runId;
    const feed = ++feedGeneration;
    try {
      unsubscribePort = port.subscribe((reading) => {
        if (
          !isRunning ||
          run !== runId ||
          feed !== feedGeneration ||
          !isForeground ||
          currentOwner() !== monitor
        )
          return;
        generation += 1;
        applyStatus(toConnectivityStatus(reading));
      });
      feedReady = true;
    } catch {
      releaseFeed();
      applyStatus('unknown');
      return;
    }
    refresh();
  }

  // The initial native AppState is passed by the hook. Null/unknown/inactive are not foreground.
  function start(initialState: AppStateStatus | null = null) {
    if (isRunning) return;
    isRunning = true;
    isForeground = initialState === 'active';
    runId += 1;
    generation += 1;
    runningMonitors.push(monitor);
    syncOnlineManager();
  }

  // Stops tracking: invalidates pending reads and events and releases the port.
  function stop() {
    if (!isRunning) return;
    isRunning = false;
    retireProof();
    runId += 1;
    generation += 1;
    releaseFeed();
    runningMonitors.splice(runningMonitors.indexOf(monitor), 1);
    syncOnlineManager();
  }

  // Every non-active state invalidates the current feed and read; returning to active creates a fresh feed/read.
  function handleAppState(state: AppStateStatus) {
    if (!isRunning) return;
    if (state !== 'active' && isForeground) {
      isForeground = false;
      generation += 1;
      releaseFeed();
      applyStatus('unknown');
    } else if (state === 'active' && !isForeground) {
      isForeground = true;
      generation += 1;
      applyStatus('unknown');
      beginForeground();
    }
  }

  const monitor: ConnectivityMonitor = {
    start,
    stop,
    refresh,
    handleAppState,
    getStatus: () => status,
    getGeneration: () => generation,
    proof,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  changeMonitorOwnership.set(monitor, (owns) => {
    // Reacquisition is a new observation lifetime. Even a queued old feed event or a
    // deferred read from a previous ownership cannot authenticate connectivity.
    generation += 1;
    releaseFeed();
    applyStatus('unknown');
    if (owns) beginForeground();
  });
  return monitor;
}

// Subscribes to nothing; used when there is no monitor so the hook order never changes.
function subscribeToNothing() {
  return () => undefined;
}

// Reports unknown; used when there is no monitor.
function readUnknownStatus(): ConnectivityStatus {
  return 'unknown';
}

type ConnectivityGate = {
  isOpen: boolean;
  status: ConnectivityStatus;
  retry: () => void;
  proof: NativeConnectionProof | null;
};

// Runs a monitor for the port while mounted. The gate opens at the first online reading and then stays open, so only startup
// is blocked; later outages reach the app through onlineManager. With no port the gate is open and nothing is tracked.
export function useConnectivityGate(port: ConnectivityPort | undefined): ConnectivityGate {
  const monitor = useMemo(() => (port ? createConnectivityMonitor(port) : undefined), [port]);
  const status = useSyncExternalStore(
    monitor?.subscribe ?? subscribeToNothing,
    monitor?.getStatus ?? readUnknownStatus
  );
  const [openedMonitor, setOpenedMonitor] = useState<ConnectivityMonitor | undefined>();

  if (monitor && status === 'online' && openedMonitor !== monitor) setOpenedMonitor(monitor);

  useEffect(() => {
    if (!monitor) return undefined;
    const appStateSubscription = AppState.addEventListener('change', monitor.handleAppState);
    monitor.start(AppState.currentState);
    return () => {
      appStateSubscription.remove();
      monitor.stop();
    };
  }, [monitor]);

  return {
    isOpen: !monitor || openedMonitor === monitor,
    status,
    proof: monitor?.proof ?? null,
    retry: () => monitor?.refresh(),
  };
}
