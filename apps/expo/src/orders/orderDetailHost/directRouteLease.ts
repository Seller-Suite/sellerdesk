import { AppState, Platform } from 'react-native';

/** One exact actual deep-link visit. Connection-independent Back requires only a mounted,
 * focused foreground route; closing it retires every pending detail and capability dispatch. */
export function createDirectOrderRouteLease() {
  let mounted = false;
  let focused = false;
  let closed = false;
  let eventActive = Platform.OS === 'web' || AppState.currentState === 'active';
  let wasLive = false;
  let generation = 0;
  let detach: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const foreground = () =>
    Platform.OS === 'web'
      ? typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        typeof document.hasFocus === 'function' &&
        document.hasFocus()
      : AppState.currentState === 'active';
  const getSnapshot = () => {
    const live = mounted && focused && !closed && eventActive && foreground();
    if (live && !wasLive) generation++;
    wasLive = live;
    return live ? generation : null;
  };
  const notify = () => {
    getSnapshot();
    listeners.forEach((listener) => listener());
  };
  return {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!detach) {
        eventActive = foreground();
        let active = true;
        if (Platform.OS === 'web') {
          const target = typeof window !== 'undefined' ? window : undefined;
          const page = typeof document !== 'undefined' ? document : undefined;
          const blur = () => {
            if (active) {
              eventActive = false;
              notify();
            }
          };
          const focus = () => {
            if (active) {
              eventActive = true;
              notify();
            }
          };
          const visibility = () => {
            if (!active) return;
            // Retire on every observed visibility event, even if the later state is already visible.
            wasLive = false;
            eventActive = foreground();
            notify();
          };
          target?.addEventListener?.('blur', blur);
          target?.addEventListener?.('focus', focus);
          page?.addEventListener?.('visibilitychange', visibility);
          detach = () => {
            active = false;
            target?.removeEventListener?.('blur', blur);
            target?.removeEventListener?.('focus', focus);
            page?.removeEventListener?.('visibilitychange', visibility);
          };
        } else {
          const subscription = AppState.addEventListener('change', (state) => {
            if (!active) return;
            eventActive = state === 'active';
            notify();
          });
          detach = () => {
            active = false;
            subscription.remove();
          };
        }
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          detach?.();
          detach = undefined;
          wasLive = false;
        }
      };
    },
    setMounted(next: boolean) {
      if (mounted !== next) {
        mounted = next;
        notify();
      }
    },
    setFocused(next: boolean) {
      if (focused !== next) {
        focused = next;
        notify();
      }
    },
    isVisitMounted: () => mounted && !closed,
    close(expected: number | null) {
      if (expected === null || getSnapshot() !== expected) return false;
      closed = true;
      notify();
      return true;
    },
  };
}
