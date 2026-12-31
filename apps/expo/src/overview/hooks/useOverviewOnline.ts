import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

/**
 * Tells whether the query client's online state says the device is connected, and re-renders the caller the moment
 * it changes. This is the one connectivity source the app feeds (the browser's events on web, and the native
 * connectivity gate when it is installed), so the Overview never keeps its own.
 */
export function useOverviewOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true
  );
}
