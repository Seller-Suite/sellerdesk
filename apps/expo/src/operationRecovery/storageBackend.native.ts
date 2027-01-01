import * as SecureStore from 'expo-secure-store';

import {
  normalizeRecoveryRaw,
  RecoveryStorageUnavailable,
  type RecoveryStorageBackend,
} from './storage';

const SLOT = 'sellerset.operation-recovery.v1';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

type SecureStorage = Pick<
  typeof SecureStore,
  'isAvailableAsync' | 'getItemAsync' | 'setItemAsync' | 'deleteItemAsync'
>;

// SecureStore has no compare-and-set. Serialize across all adapter instances in this JS runtime.
// Cross-process/device recovery is not guaranteed; the server's authoritative prepare/fence is required.
let tail: Promise<unknown> = Promise.resolve();
// In-memory only; never added to the encrypted token. Retires same-token ABA in this runtime.
let revision = 0;
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = tail.then(work);
  tail = next.catch(() => undefined);
  return next;
}

export function createNativeRecoveryBackend(
  store: SecureStorage = SecureStore
): RecoveryStorageBackend {
  async function readRaw() {
    if (!(await store.isAvailableAsync())) throw new RecoveryStorageUnavailable();
    return store.getItemAsync(SLOT, OPTIONS);
  }
  return {
    read: () =>
      serialize(async () => {
        const raw = await readRaw();
        return raw === null ? null : { raw, revision: String(revision) };
      }),
    reserveIfEmpty: (raw, isCurrent) =>
      serialize(async () => {
        if (!isCurrent()) return false;
        const existing = await readRaw();
        if (existing !== null || !isCurrent()) return false;
        const normalized = normalizeRecoveryRaw(raw);
        revision += 1;
        await store.setItemAsync(SLOT, normalized, OPTIONS);
        return true;
      }),
    clearIfSame: (record, isCurrent) =>
      serialize(async () => {
        if (!isCurrent()) return false;
        const existing = await readRaw();
        if (existing !== record.raw || record.revision !== String(revision) || !isCurrent())
          return false;
        revision += 1;
        await store.deleteItemAsync(SLOT, OPTIONS);
        return true;
      }),
  };
}

/** Metro's native resolution selects OS-backed SecureStore, never plaintext storage. */
export const createRecoveryStorageBackend = createNativeRecoveryBackend;
