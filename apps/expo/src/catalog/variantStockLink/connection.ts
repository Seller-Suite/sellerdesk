import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import type { CatalogConnectionProof } from './types';

/** Native connectivity is not a verified signal yet; do not infer it from TanStack's default. */
export function isVariantStockConnectionCurrent(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine === true &&
    onlineManager.isOnline()
  );
}

/** Subscribe to browser connectivity; no native provider or root connectivity configuration is changed. */
function subscribe(listener: () => void) {
  const unsubscribe = onlineManager.subscribe(listener);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', listener);
    window.addEventListener('offline', listener);
  }
  return () => {
    unsubscribe();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', listener);
      window.removeEventListener('offline', listener);
    }
  };
}

/** Returns both the subscribed snapshot and a synchronous browser-only proof for actual dispatch. */
export function useVariantStockConnection(): CatalogConnectionProof {
  const ready = useSyncExternalStore(subscribe, isVariantStockConnectionCurrent, () => false);
  return { ready, isCurrent: isVariantStockConnectionCurrent };
}
