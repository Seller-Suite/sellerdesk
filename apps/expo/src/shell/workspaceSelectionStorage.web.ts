import type { WorkspaceSelectionStorage } from './types';

// Returns the browser's localStorage, or undefined during static rendering or when the browser blocks storage.
function getLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

// Web storage: the selected business id lives in localStorage; blocked or missing storage means nothing is remembered.
export const workspaceSelectionStorage: WorkspaceSelectionStorage = {
  read: async (storageKey) => {
    try {
      return getLocalStorage()?.getItem(storageKey) ?? null;
    } catch {
      return null;
    }
  },
  write: async (storageKey, workspaceId) => {
    try {
      getLocalStorage()?.setItem(storageKey, workspaceId);
    } catch {
      // The choice still applies for this session when storage is blocked or full.
    }
  },
};
