import { AppState } from 'react-native';

import type { NativeConnectionProof } from '@/providers/types';
import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

/** Combines the actual native network owner and positive local foreground into one read lifetime.
 * A native background event retires the token synchronously, including an active→background→active
 * batch before React (or the app-wide connectivity monitor) has published a new render. */
export function createCustomerNativeFeatureConnection(
  native: NativeConnectionProof
): CapabilityConnectionProof {
  let eventActive = AppState.currentState === 'active';
  let prior: number | null = null;
  let generation = 0;
  let detach: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const observe = () => {
    const next = eventActive && AppState.currentState === 'active' ? native.getSnapshot() : null;
    if (next !== null && next !== prior) generation += 1;
    prior = next;
    return next === null ? null : generation;
  };
  const notify = () => {
    observe();
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot: observe,
    subscribe(listener) {
      listeners.add(listener);
      if (!detach) {
        eventActive = AppState.currentState === 'active';
        let subscribed = true;
        const stopNative = native.subscribe(() => {
          if (subscribed) notify();
        });
        const state = AppState.addEventListener('change', (value) => {
          if (!subscribed) return;
          eventActive = value === 'active';
          notify();
        });
        detach = () => {
          subscribed = false;
          stopNative();
          state.remove();
          prior = null;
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
  };
}
