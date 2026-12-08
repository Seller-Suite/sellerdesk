import * as SecureStore from 'expo-secure-store';

import type { WorkspaceSelectionStorage } from './types';

// Native storage: the selected business id is kept in the device keychain/keystore, one entry per user.
export const workspaceSelectionStorage: WorkspaceSelectionStorage = {
  read: (storageKey) => SecureStore.getItemAsync(storageKey),
  write: (storageKey, workspaceId) => SecureStore.setItemAsync(storageKey, workspaceId),
};
