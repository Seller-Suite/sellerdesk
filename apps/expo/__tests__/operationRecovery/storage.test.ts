import type { OperationRecoveryToken } from '@repo/contracts';
import { operationRecoveryFingerprintPreimage } from '@repo/contracts';
import * as SecureStore from 'expo-secure-store';

import { createSecureRecoveryToken } from '@/operationRecovery/crypto';
import {
  createDeviceRecoveryStore,
  type RecoveryOpening,
  type RecoveryReceiptReader,
} from '@/operationRecovery/storage';
import { createNativeRecoveryBackend } from '@/operationRecovery/storageBackend.native';
import {
  createIndexedDBRecoveryDatabase,
  createWebRecoveryBackend,
  type CipherEnvelope,
  type WebRecoveryDatabase,
} from '@/operationRecovery/webRecoveryBackend';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
  isAvailableAsync: jest.fn(),
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

// Jest runs in Node; the app's native TypeScript config deliberately does not include Node globals.
const { createHash, webcrypto } = jest.requireActual<{
  webcrypto: Crypto;
  createHash: (algorithm: string) => {
    update: (value: string) => { digest: (encoding: 'hex') => string };
  };
}>('node:crypto');

const token: OperationRecoveryToken = {
  operationId: '11111111-1111-4111-8111-111111111111',
  fingerprint: 'a'.repeat(64),
};
const other: OperationRecoveryToken = {
  operationId: '22222222-2222-4222-8222-222222222222',
  fingerprint: 'b'.repeat(64),
};
const scope = {
  userId: 'synthetic-user',
  sessionId: 'synthetic-session',
  workspaceId: '33333333-3333-4333-8333-333333333333',
  memberId: '44444444-4444-4444-8444-444444444444',
  kind: 'manual_order_create' as const,
};
const opening: RecoveryOpening = { ...scope, isCurrent: () => true };
const receipt = {
  ...token,
  kind: scope.kind,
  workspaceId: scope.workspaceId,
  memberId: scope.memberId,
  status: 'committed' as const,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function nativeFixture() {
  let raw: string | null = null;
  const storage = {
    isAvailableAsync: jest.fn(async () => true),
    getItemAsync: jest.fn(async () => raw),
    setItemAsync: jest.fn(async (_key: string, value: string) => {
      raw = value;
    }),
    deleteItemAsync: jest.fn(async () => {
      raw = null;
    }),
  };
  const readReceipt = jest.fn<
    ReturnType<RecoveryReceiptReader>,
    Parameters<RecoveryReceiptReader>
  >();
  readReceipt.mockResolvedValue(receipt);
  return {
    storage,
    readReceipt,
    device: createDeviceRecoveryStore(createNativeRecoveryBackend(storage), readReceipt),
    backup: () => raw,
    corrupt: () => {
      raw = '{"unapprovedPayload":"TEST-ONLY secret"}';
    },
  };
}

describe('OS-backed device recovery storage', () => {
  it('uses the SecureStore key for exactly the two-field token, not actor or operation data', async () => {
    const f = nativeFixture();
    expect(await f.device.readPending(opening)).toEqual({ status: 'empty' });
    expect(await f.device.reserve(opening, token)).toEqual({ status: 'reserved' });
    expect(f.storage.setItemAsync).toHaveBeenCalledWith(
      'sellerset.operation-recovery.v1',
      JSON.stringify(token),
      { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
    );
    expect(await f.device.readPending(opening)).toEqual({ status: 'pending', token });
    expect(await f.device.reserve(opening, token)).toEqual({ status: 'occupied' });
    expect(await f.device.reserve(opening, other)).toEqual({ status: 'occupied' });
    expect(f.storage.setItemAsync).toHaveBeenCalledTimes(1);
    expect(JSON.parse(f.backup()!)).toEqual(token);
  });

  it('serializes two adapter instances in one native runtime; only one obtains a reservation', async () => {
    const f = nativeFixture();
    const second = createDeviceRecoveryStore(createNativeRecoveryBackend(f.storage), f.readReceipt);
    const write = deferred<void>();
    f.storage.setItemAsync.mockImplementationOnce(async (_key, value) => {
      await write.promise;
      f.storage.getItemAsync.mockResolvedValue(value);
    });
    const a = f.device.reserve(opening, token);
    const b = second.reserve(opening, other);
    write.resolve();
    await expect(a).resolves.toEqual({ status: 'reserved' });
    await expect(b).resolves.toEqual({ status: 'occupied' });
    expect(f.storage.setItemAsync).toHaveBeenCalledTimes(1);
  });

  it('retires an old native clear after the same token is removed and reserved again', async () => {
    const f = nativeFixture();
    const backend = createNativeRecoveryBackend(f.storage);
    await f.device.reserve(opening, token);
    const earlier = (await backend.read())!;
    await f.device.reconcileAndClear(opening);
    await f.device.reserve(opening, token);
    expect(await backend.clearIfSame(earlier, () => true)).toBe(false);
    expect(await f.device.readPending(opening)).toEqual({ status: 'pending', token });
  });

  it('does not clear unknown, pending, foreign, mismatched, or malformed receipts', async () => {
    const f = nativeFixture();
    await f.device.reserve(opening, token);
    const answers = [
      { ...token, status: 'unknown' },
      { ...receipt, status: 'pending' },
      { ...receipt, workspaceId: scope.memberId },
      { ...receipt, memberId: scope.workspaceId },
      { ...receipt, kind: 'product_create' },
      { ...receipt, fingerprint: other.fingerprint },
      { ...receipt, operationId: other.operationId },
      { ...receipt, payload: 'TEST-ONLY secret' },
    ];
    for (const answer of answers) {
      f.readReceipt.mockResolvedValueOnce(answer);
      const result = await f.device.reconcileAndClear(opening);
      expect(result.status).not.toBe('resolved');
      expect(f.backup()).toBe(JSON.stringify(token));
    }
    expect(f.storage.deleteItemAsync).not.toHaveBeenCalled();
    expect(f.readReceipt).toHaveBeenCalledWith(opening, token);
  });

  it.each(['committed', 'definitive_not_committed'] as const)(
    'clears only a current exact terminal %s after fresh receipt transport',
    async (status) => {
      const f = nativeFixture();
      await f.device.reserve(opening, token);
      f.readReceipt.mockResolvedValueOnce({ ...receipt, status });
      // A restarted caller does not know the kind until the authorized server receipt supplies it.
      const restart = { ...opening, kind: undefined };
      await expect(f.device.reconcileAndClear(restart)).resolves.toEqual({
        status: 'resolved',
        outcome: status,
        kind: scope.kind,
      });
      expect(f.readReceipt).toHaveBeenCalledWith(restart, token);
      expect(f.storage.deleteItemAsync).toHaveBeenCalledTimes(1);
      expect(f.backup()).toBeNull();
    }
  );

  it('retains an unresolved token on retirement during receipt transport or failed recovery', async () => {
    const f = nativeFixture();
    await f.device.reserve(opening, token);
    let live = true;
    const original = { ...opening, isCurrent: () => live };
    const pending = deferred<unknown>();
    const started = deferred<void>();
    f.readReceipt.mockImplementationOnce(async () => {
      started.resolve();
      return pending.promise;
    });
    const recovery = f.device.reconcileAndClear(original);
    await started.promise;
    live = false;
    pending.resolve(receipt);
    await expect(recovery).resolves.toEqual({ status: 'blocked' });
    expect(f.storage.deleteItemAsync).not.toHaveBeenCalled();
    f.readReceipt.mockRejectedValueOnce(new Error('TEST-ONLY unavailable'));
    await expect(f.device.reconcileAndClear(opening)).resolves.toEqual({ status: 'blocked' });
    expect(f.backup()).toBe(JSON.stringify(token));
  });

  it('blocks unavailable storage, corrupt records and unapproved token fields without clearing anything', async () => {
    const f = nativeFixture();
    f.storage.isAvailableAsync.mockResolvedValueOnce(false);
    expect(await f.device.reserve(opening, token)).toEqual({ status: 'blocked' });
    expect(
      await f.device.reserve(opening, { ...token, payload: 'TEST-ONLY' } as OperationRecoveryToken)
    ).toEqual({ status: 'blocked' });
    f.corrupt();
    expect(await f.device.readPending(opening)).toEqual({ status: 'blocked' });
    expect(await f.device.reconcileAndClear(opening)).toEqual({ status: 'blocked' });
    expect(await f.device.reserve(opening, token)).toEqual({ status: 'occupied' });
    expect(f.storage.setItemAsync).not.toHaveBeenCalled();
    expect(f.storage.deleteItemAsync).not.toHaveBeenCalled();
  });
});

function webFixture() {
  let key: unknown;
  let envelope: CipherEnvelope | undefined;
  const database: WebRecoveryDatabase = {
    read: async () => ({ key, envelope }),
    chooseKey: async (candidate) => {
      if (key === undefined && envelope === undefined) key = candidate;
      return key;
    },
    reserve: async (next, keyId, isCurrent) => {
      if (envelope !== undefined || (key as { id?: string })?.id !== keyId || !isCurrent())
        return false;
      envelope = next;
      return true;
    },
    clear: async (revision, isCurrent) => {
      if (!envelope || revision !== envelope.iv + ':' + envelope.ciphertext || !isCurrent())
        return false;
      envelope = undefined;
      return true;
    },
  };
  const crypto = webcrypto;
  const reader: RecoveryReceiptReader = async () => receipt;
  return {
    database,
    crypto,
    device: createDeviceRecoveryStore(createWebRecoveryBackend(database, crypto), reader),
    second: () => createDeviceRecoveryStore(createWebRecoveryBackend(database, crypto), reader),
    peek: () => ({ key, envelope }),
    loseKey: () => {
      key = undefined;
    },
    tamperCiphertext: () => {
      if (envelope)
        envelope = {
          ...envelope,
          ciphertext: (envelope.ciphertext[0] === 'a' ? 'b' : 'a') + envelope.ciphertext.slice(1),
        };
    },
  };
}

describe('WebCrypto encrypted recovery backend with injected atomic database', () => {
  it('stores nonextractable AES key plus authenticated ciphertext and reads after recreation', async () => {
    const f = webFixture();
    expect(await f.device.reserve(opening, token)).toEqual({ status: 'reserved' });
    const stored = f.peek();
    const key = (stored.key as { key: CryptoKey }).key;
    expect(key.extractable).toBe(false);
    await expect(f.crypto.subtle.exportKey('raw', key)).rejects.toBeDefined();
    expect(stored.envelope?.iv).toHaveLength(24);
    expect(JSON.stringify(stored.envelope)).not.toContain(token.operationId);
    expect(JSON.stringify(stored.envelope)).not.toContain(token.fingerprint);
    expect(await f.second().readPending(opening)).toEqual({ status: 'pending', token });
    expect(await f.second().reconcileAndClear(opening)).toEqual({
      status: 'resolved',
      outcome: 'committed',
      kind: scope.kind,
    });
    expect(f.peek().envelope).toBeUndefined();
    expect(f.peek().key).toBeDefined();
  });

  it('does not overwrite when two tabs acquire an initial slot simultaneously', async () => {
    const f = webFixture();
    const responses = await Promise.all([
      f.device.reserve(opening, token),
      f.second().reserve(opening, other),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual(['occupied', 'reserved']);
    const expected = responses[0]?.status === 'reserved' ? token : other;
    expect(await f.second().readPending(opening)).toEqual({ status: 'pending', token: expected });
  });

  it.each(['lost key', 'tampered ciphertext'] as const)('fails closed on %s', async (kind) => {
    const f = webFixture();
    await f.device.reserve(opening, token);
    if (kind === 'lost key') f.loseKey();
    else f.tamperCiphertext();
    expect(await f.second().readPending(opening)).toEqual({ status: 'blocked' });
    expect(await f.second().reconcileAndClear(opening)).toEqual({ status: 'blocked' });
    expect(await f.second().reserve(opening, other)).toEqual({ status: 'occupied' });
    expect(f.peek().envelope).toBeDefined();
  });

  it('cannot clear a replacement ciphertext after a concurrent resolved reservation', async () => {
    const f = webFixture();
    await f.device.reserve(opening, token);
    const backend = createWebRecoveryBackend(f.database, f.crypto);
    const old = (await backend.read())!;
    await f.device.reconcileAndClear(opening);
    await f.second().reserve(opening, other);
    expect(await backend.clearIfSame(old, () => true)).toBe(false);
    expect(await f.second().readPending(opening)).toEqual({ status: 'pending', token: other });
  });

  it('generates a secure UUIDv4 and exact versioned SHA256 fingerprint without persisting a preimage', async () => {
    const f = webFixture();
    const hash = 'c'.repeat(64);
    const minted = await createSecureRecoveryToken(scope.kind, hash, f.crypto);
    expect(minted.operationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    const expected = createHash('sha256')
      .update(operationRecoveryFingerprintPreimage(scope.kind, minted.operationId, hash))
      .digest('hex');
    expect(minted.fingerprint).toBe(expected);
    const unavailable = { getRandomValues: f.crypto.getRandomValues.bind(f.crypto) } as Crypto;
    await expect(createSecureRecoveryToken(scope.kind, hash, unavailable)).rejects.toMatchObject({
      name: 'RecoveryStorageUnavailable',
    });
  });
});

// Models IndexedDB request completion and transaction ordering. This is not a browser/device proof.
function syntheticIndexedDB() {
  let records = new Map<string, unknown>();
  let created = false;
  let tail: Promise<unknown> = Promise.resolve();
  type Request = { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void };
  const db = {
    close: jest.fn(),
    objectStoreNames: { contains: () => created },
    createObjectStore: () => {
      created = true;
    },
    transaction: () => {
      const jobs: (() => void)[] = [];
      let working: Map<string, unknown>;
      let aborted = false;
      const tx = {
        oncomplete: () => undefined,
        onabort: () => undefined,
        abort: () => {
          aborted = true;
          tx.onabort();
        },
        objectStore: () => ({
          get: (key: string) => {
            const request: Request = {};
            jobs.push(() => {
              request.result = working.get(key);
              request.onsuccess?.();
            });
            return request;
          },
          add: (value: unknown, key: string) => {
            jobs.push(() => {
              if (working.has(key)) tx.abort();
              else working.set(key, value);
            });
          },
          delete: (key: string) => {
            jobs.push(() => {
              working.delete(key);
            });
          },
        }),
      };
      tail = tail.then(() => {
        working = new Map(records);
        while (jobs.length && !aborted) jobs.shift()?.();
        if (!aborted) {
          records = working;
          tx.oncomplete();
        }
      });
      return tx;
    },
  };
  const factory = {
    open: () => {
      const request: Request = {};
      void Promise.resolve().then(() => {
        request.result = db;
        if (!created) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  } as unknown as IDBFactory;
  return { factory, records: () => records, removeKey: () => records.delete('key') };
}

describe('actual IndexedDB transaction adapter with synthetic request events', () => {
  it('reserves atomically across two interfaces and refuses a retired or replaced record clear', async () => {
    const fake = syntheticIndexedDB();
    const a = createWebRecoveryBackend(createIndexedDBRecoveryDatabase(fake.factory), webcrypto);
    const b = createWebRecoveryBackend(createIndexedDBRecoveryDatabase(fake.factory), webcrypto);
    const results = await Promise.all([
      a.reserveIfEmpty(JSON.stringify(token), () => true),
      b.reserveIfEmpty(JSON.stringify(other), () => true),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect([...fake.records().keys()].sort()).toEqual(['key', 'pending']);
    const original = (await a.read())!;
    expect(JSON.parse(original.raw)).toEqual(results[0] ? token : other);
    expect(await b.clearIfSame(original, () => false)).toBe(false);
    expect(await b.clearIfSame(original, () => true)).toBe(true);
    expect(await a.reserveIfEmpty(JSON.stringify(token), () => true)).toBe(true);
    expect(await b.clearIfSame(original, () => true)).toBe(false);
    expect(await a.read()).not.toBeNull();
    fake.removeKey();
    await expect(a.read()).rejects.toMatchObject({ name: 'RecoveryStorageUnavailable' });
    expect(await a.reserveIfEmpty(JSON.stringify(other), () => true)).toBe(false);
    expect(fake.records().has('pending')).toBe(true);
  });
});

describe('exact expected operation token boundary', () => {
  it('does not read a successor receipt or clear the successor when the requested slot was replaced before the call', async () => {
    const f = nativeFixture();
    await f.device.reserve(opening, token);
    expect(await f.device.reconcileAndClear(opening, token)).toMatchObject({ status: 'resolved' });
    await f.device.reserve(opening, other);
    f.readReceipt.mockClear();
    f.storage.deleteItemAsync.mockClear();
    f.readReceipt.mockResolvedValue({ ...receipt, ...other });
    expect(await f.device.reconcileAndClear(opening, token)).toEqual({ status: 'blocked' });
    expect(f.readReceipt).not.toHaveBeenCalled();
    expect(f.storage.deleteItemAsync).not.toHaveBeenCalled();
    expect(JSON.parse(f.backup()!)).toEqual(other);
    // The fresh global recovery flow can still reconcile the currently reserved token.
    expect(await f.device.reconcileAndClear(opening)).toMatchObject({ status: 'resolved' });
  });

  it('refuses a successor reserved while the predecessor receipt read is held', async () => {
    const f = nativeFixture();
    await f.device.reserve(opening, token);
    const started = deferred<void>();
    const hold = deferred<unknown>();
    f.readReceipt.mockImplementationOnce(async () => {
      started.resolve();
      return hold.promise;
    });
    const earlier = f.device.reconcileAndClear(opening, token);
    await started.promise;
    f.readReceipt.mockResolvedValue(receipt);
    expect(await f.device.reconcileAndClear(opening, token)).toMatchObject({ status: 'resolved' });
    await f.device.reserve(opening, other);
    hold.resolve(receipt);
    expect(await earlier).toEqual({ status: 'blocked' });
    expect(JSON.parse(f.backup()!)).toEqual(other);
    expect(f.storage.deleteItemAsync).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed or same-ID different-fingerprint expected token without transport', async () => {
    const f = nativeFixture();
    await f.device.reserve(opening, token);
    expect(
      await f.device.reconcileAndClear(opening, { ...token, fingerprint: 'not-a-hash' })
    ).toEqual({ status: 'blocked' });
    expect(
      await f.device.reconcileAndClear(opening, { ...token, fingerprint: other.fingerprint })
    ).toEqual({ status: 'blocked' });
    expect(f.readReceipt).not.toHaveBeenCalled();
    expect(f.storage.deleteItemAsync).not.toHaveBeenCalled();
  });
});
