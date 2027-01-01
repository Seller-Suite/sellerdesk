import { createDeviceRecoveryStore, type RecoveryReceiptReader } from './storage';
import { createRecoveryStorageBackend } from './storageBackend';

export { createSecureRecoveryToken } from './crypto';
export type { RecoveryOpening, RecoveryReceiptReader } from './storage';

/** The actual platform adapter is selected by Metro; unsupported web storage is not a usable fallback. */
export function createPlatformOperationRecoveryStore(readReceipt: RecoveryReceiptReader) {
  try {
    return createDeviceRecoveryStore(createRecoveryStorageBackend(), readReceipt);
  } catch {
    return null;
  }
}
