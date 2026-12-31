import { useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

/** Browser connection indication only. Unknown/native is false until the actual native authority is wired. */
export function isBrowserOnline(): boolean {
  return Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === true;
}

type Snapshot = { online: boolean; epoch: number };
const SERVER_SNAPSHOT: Snapshot = { online: false, epoch: 0 };

/** Each observed connectivity transition changes the epoch, including a batched offline/online pair. */
export function createBrowserConnectionStore(readOnline = isBrowserOnline) {
  let value: Snapshot = { online: readOnline(), epoch: 0 };
  const listeners = new Set<() => void>();
  const update = (online: boolean) => {
    value = { online, epoch: value.epoch + 1 };
  };
  const snapshot = () => {
    const online = readOnline();
    if (online !== value.online) update(online);
    return value;
  };
  const onChange = () => {
    // Even if the browser already reports the later state, this event retires the earlier epoch.
    update(readOnline());
    for (const listener of listeners) listener();
  };
  return {
    snapshot,
    isCurrent: (epoch: number) => {
      const now = snapshot();
      return now.online && now.epoch === epoch;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1 && Platform.OS === 'web' && typeof window !== 'undefined') {
        window.addEventListener('online', onChange);
        window.addEventListener('offline', onChange);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && Platform.OS === 'web' && typeof window !== 'undefined') {
          window.removeEventListener('online', onChange);
          window.removeEventListener('offline', onChange);
        }
      };
    },
    // Exposed for deterministic synthetic platform-event tests only, not a connectivity override in the route.
    onChange,
  };
}

export function useBrowserConnection() {
  const [store] = useState(() => createBrowserConnectionStore());
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot, () => SERVER_SNAPSHOT);
  return { ...snapshot, isCurrent: store.isCurrent };
}
