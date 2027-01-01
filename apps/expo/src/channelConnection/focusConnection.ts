import { onlineManager } from '@tanstack/react-query';
import { AppState } from 'react-native';

import type { NativeConnectionProof } from '@/providers/types';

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

/** Native readiness requires the #218 controlled connectivity owner and foreground proof.
 * Route focus is a separate, synchronously retiring lifetime; unknown defaults never open it. */
export function createNativeChannelFocusConnection(native: NativeConnectionProof | null) {
  let focused = false;
  let eventActive = AppState.currentState === 'active';
  let generation = 0;
  let previous: number | null = null;
  let detach: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const snapshot = () => {
    const physical = native?.getSnapshot() ?? null;
    const next =
      focused && eventActive && AppState.currentState === 'active' && onlineManager.isOnline()
        ? physical
        : null;
    if (next !== null && next !== previous) generation++;
    previous = next;
    return next === null ? null : generation;
  };
  const notify = () => {
    snapshot();
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot: snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!detach) {
        eventActive = AppState.currentState === 'active';
        let active = true;
        const changed = () => {
          if (active) notify();
        };
        const stopNative = native?.subscribe(changed);
        const stopOnline = onlineManager.subscribe(changed);
        const appState = AppState.addEventListener('change', (value) => {
          if (!active) return;
          eventActive = value === 'active';
          notify();
        });
        detach = () => {
          active = false;
          stopNative?.();
          stopOnline();
          appState.remove();
          previous = null;
        };
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          detach?.();
          detach = undefined;
        }
      };
    },
    setFocused(next: boolean) {
      if (next === focused) return;
      focused = next;
      notify();
    },
  };
}
