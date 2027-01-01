import { onlineManager } from '@tanstack/react-query';
import { Platform } from 'react-native';

/** A route-local, never-reused focus and browser connection generation.
 * Native remains unavailable until an actual feature proof is wired. */
export function createOverviewConnection() {
  const listeners = new Set<() => void>();
  let focused = false;
  let generation = 0;
  let cleanup: (() => void) | undefined;
  const advance = () => {
    generation++;
    listeners.forEach((listener) => listener());
  };
  const getSnapshot = () =>
    focused &&
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === true &&
    onlineManager.isOnline()
      ? generation
      : null;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!cleanup) {
      const stop = onlineManager.subscribe(advance);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('online', advance);
        window.addEventListener('offline', advance);
      }
      cleanup = () => {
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
        cleanup?.();
        cleanup = undefined;
      }
    };
  };
  return {
    getSnapshot,
    subscribe,
    isFocused: () => focused,
    setFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      advance();
    },
  };
}
