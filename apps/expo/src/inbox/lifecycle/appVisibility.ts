import { AppState, Platform } from 'react-native';

import type { InboxLifecycleProof } from './port';

/** The local visibility port never treats unknown native state or a missing browser document as foreground. */
export function createInboxAppVisibilityProof(): InboxLifecycleProof {
  if (Platform.OS !== 'web') {
    return {
      read: () => AppState.currentState === 'active',
      subscribe(listener) {
        const subscription = AppState.addEventListener('change', listener);
        return () => subscription.remove();
      },
    };
  }
  return {
    read: () =>
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      document.hasFocus(),
    subscribe(listener) {
      if (typeof document === 'undefined' || typeof window === 'undefined') return () => undefined;
      document.addEventListener('visibilitychange', listener);
      window.addEventListener('focus', listener);
      window.addEventListener('blur', listener);
      return () => {
        document.removeEventListener('visibilitychange', listener);
        window.removeEventListener('focus', listener);
        window.removeEventListener('blur', listener);
      };
    },
  };
}
