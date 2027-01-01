import { onlineManager } from '@tanstack/react-query';
import { AppState, Platform } from 'react-native';

import type { NativeConnectionProof } from '@/providers/types';

/** A route-local, never-reused focus and browser connection generation.
 * Native uses the separate positive proof below. */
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

/** Native #218 positive proof, route focus and local foreground are independently required.
 * Each observed loss retires prior epochs before React can render, even on a batched ABA. */
export function createNativeOverviewConnection(native: NativeConnectionProof | null) {
  const listeners = new Set<() => void>();
  let focused = false;
  let eventActive = AppState.currentState === 'active';
  let generation = 0;
  let previous: number | null = null;
  let cleanup: (() => void) | undefined;
  const getSnapshot = () => {
    const positive =
      focused && eventActive && AppState.currentState === 'active' && onlineManager.isOnline()
        ? (native?.getSnapshot() ?? null)
        : null;
    if (positive !== null && positive !== previous) generation++;
    previous = positive;
    return positive === null ? null : generation;
  };
  const notify = () => {
    getSnapshot();
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!cleanup) {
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
        cleanup = () => {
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
          cleanup?.();
          cleanup = undefined;
        }
      };
    },
    isFocused: () => focused,
    setFocused(next: boolean) {
      if (focused === next) return;
      focused = next;
      notify();
    },
  };
}
