import {
  operationRecoveryFingerprintPreimage,
  operationRecoveryTokenSchema,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
} from '@repo/contracts';

import { RecoveryStorageUnavailable } from './storage';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');

/** Secure runtime crypto only. A device lacking SHA-256 or secure random bytes cannot queue a new operation. */
export async function createSecureRecoveryToken(
  kind: OperationRecoveryKind,
  legacyRequestHash: string,
  crypto: Pick<Crypto, 'getRandomValues' | 'subtle'> | undefined = globalThis.crypto
): Promise<OperationRecoveryToken> {
  if (!crypto?.subtle || typeof crypto.getRandomValues !== 'function')
    throw new RecoveryStorageUnavailable();
  try {
    const random = crypto.getRandomValues(new Uint8Array(16));
    random[6] = (random[6]! & 0x0f) | 0x40;
    random[8] = (random[8]! & 0x3f) | 0x80;
    const id = hex(random);
    const operationId = [
      id.slice(0, 8),
      id.slice(8, 12),
      id.slice(12, 16),
      id.slice(16, 20),
      id.slice(20),
    ].join('-');
    const preimage = operationRecoveryFingerprintPreimage(kind, operationId, legacyRequestHash);
    const fingerprint = hex(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preimage)))
    );
    return operationRecoveryTokenSchema.parse({ operationId, fingerprint });
  } catch {
    throw new RecoveryStorageUnavailable();
  }
}
