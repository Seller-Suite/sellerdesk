import { onlineManager } from '@tanstack/react-query';

import { isBrowserOnline } from '@/inboxSetup/useIsOnline';

/** An exact browser/focus opening. Every observed online, offline or focus transition
 * retires earlier requests even when React batches the corresponding renders. */
export function createChannelFocusConnection(readOnline = isBrowserOnline) {
  let focused = false;
  let generation = 0;
  let lastOnline = readOnline();
  let stopNetwork: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const advance = () => {
    lastOnline = readOnline();
    generation++;
    listeners.forEach((listener) => listener());
  };
  const getSnapshot = () => {
    const online = readOnline();
    if (online !== lastOnline) {
      lastOnline = online;
      generation++;
    }
    return focused && online && onlineManager.isOnline() ? generation : null;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!stopNetwork) {
      const stop = onlineManager.subscribe(advance);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', advance);
        window.addEventListener('offline', advance);
      }
      stopNetwork = () => {
        stop();
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('online', advance);
          window.removeEventListener('offline', advance);
        }
      };
    }
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        stopNetwork?.();
        stopNetwork = undefined;
      }
    };
  };
  return {
    getSnapshot,
    subscribe,
    setFocused(next: boolean) {
      if (next === focused) return;
      focused = next;
      advance();
    },
  };
}
