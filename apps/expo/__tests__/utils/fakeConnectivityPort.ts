import type { ConnectivityPort, ConnectivityReading } from '@/providers/types';

type PendingRead = {
  resolve: (reading: ConnectivityReading) => void;
  reject: (error: unknown) => void;
};

// A synthetic network source: reads stay pending until the test settles them, and listeners are kept after cleanup
// so a test can still deliver a late event to a retired subscription.
export function createFakeConnectivityPort() {
  const pendingReads: PendingRead[] = [];
  const everSubscribed: ((reading: ConnectivityReading) => void)[] = [];
  const liveListeners = new Set<(reading: ConnectivityReading) => void>();
  const unsubscribe = jest.fn();

  const port: ConnectivityPort = {
    fetch: jest.fn(
      () =>
        new Promise<ConnectivityReading>((resolve, reject) => {
          pendingReads.push({ resolve, reject });
        })
    ),
    subscribe: jest.fn((listener) => {
      everSubscribed.push(listener);
      liveListeners.add(listener);
      return () => {
        unsubscribe();
        liveListeners.delete(listener);
      };
    }),
  };

  return {
    port,
    unsubscribe,
    pendingReads,
    liveListenerCount: () => liveListeners.size,
    // Delivers a reading to every listener still subscribed.
    emit: (reading: ConnectivityReading) => liveListeners.forEach((listener) => listener(reading)),
    // Delivers a reading to every listener ever subscribed, including ones already cleaned up.
    emitToAll: (reading: ConnectivityReading) =>
      everSubscribed.forEach((listener) => listener(reading)),
    // Delivers a reading only to the subscription made at the given position, live or retired.
    emitToSubscription: (index: number, reading: ConnectivityReading) =>
      everSubscribed[index]?.(reading),
    // Settles the read at the given position (default: the newest) with a reading.
    resolveRead: (reading: ConnectivityReading, index = pendingReads.length - 1) =>
      pendingReads[index]?.resolve(reading),
    rejectRead: (error: unknown = new Error('read failed'), index = pendingReads.length - 1) =>
      pendingReads[index]?.reject(error),
  };
}

export const ONLINE: ConnectivityReading = { isConnected: true, isServiceReachable: true };
export const OFFLINE: ConnectivityReading = { isConnected: false, isServiceReachable: false };
