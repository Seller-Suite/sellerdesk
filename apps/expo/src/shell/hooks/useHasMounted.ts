import { useSyncExternalStore } from 'react';

// Nothing changes after mount, so the store has no subscription to announce.
function subscribeToNothing() {
  return () => undefined;
}

// True only after the client has rendered, so layout chosen from the window width is never built during static rendering.
export function useHasMounted(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
}
