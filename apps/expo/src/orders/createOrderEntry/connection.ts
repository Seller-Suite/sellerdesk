import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

import type { ConnectionEnvironment, CreateOrderConnectionProof } from './types';

/** Native connectivity is not a verified physical signal yet; TanStack's default-true manager is not proof. */
export function isBrowserConnectionLive(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === true &&
    onlineManager.isOnline()
  );
}

/** Listen to browser connectivity events only; no native provider or root configuration is touched. */
function listenToBrowserConnection(notify: () => void): () => void {
  const stopManager = onlineManager.subscribe(notify);
  const target = typeof window !== 'undefined' ? window : undefined;
  target?.addEventListener?.('online', notify);
  target?.addEventListener?.('offline', notify);
  return () => {
    stopManager();
    target?.removeEventListener?.('online', notify);
    target?.removeEventListener?.('offline', notify);
  };
}

const browserEnvironment: ConnectionEnvironment = {
  isLive: isBrowserConnectionLive,
  listen: listenToBrowserConnection,
};

/**
 * Build a connection proof. The snapshot is null while not live and a fresh generation after every
 * recovery, so an offline then online round trip between two checks (A to B to A) never matches the
 * generation an earlier verification captured. Events are observed from the first use onward.
 */
export function createConnectionProof(
  environment: ConnectionEnvironment = browserEnvironment
): CreateOrderConnectionProof {
  let generation = 0;
  let live = false;
  let stopListening: (() => void) | undefined;
  const listeners = new Set<() => void>();

  // Compare the live signal with the last one seen; a recovery publishes the next generation.
  function sync(): number | null {
    const now = environment.isLive();
    if (now && !live) generation += 1;
    live = now;
    return now ? generation : null;
  }
  // Attach once so an offline blip is recorded even when nobody is reading at that moment.
  function ensureListening() {
    stopListening ??= environment.listen(() => {
      sync();
      for (const notify of [...listeners]) notify();
    });
  }
  return {
    // Return the current generation, or null while offline or unknown.
    getSnapshot() {
      ensureListening();
      return sync();
    },
    // Register a listener for connection changes and return its unsubscribe.
    subscribe(notify) {
      ensureListening();
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

/** The one proof shared by the Orders route and its manual create host. */
export const createOrderConnectionProof = createConnectionProof();
