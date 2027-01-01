import {
  normalizeRecoveryRaw,
  RecoveryStorageUnavailable,
  type RecoveryStorageBackend,
} from './storage';

const DB_NAME = 'sellerset-operation-recovery-v1';
const STORE_NAME = 'encrypted';
const KEY_SLOT = 'key';
const TOKEN_SLOT = 'pending';
const AAD = 'sellerset-operation-recovery-v1:pending';

type KeyRecord = { id: string; key: CryptoKey };
export type CipherEnvelope = { version: 1; iv: string; ciphertext: string };
type StoredState = { key: unknown; envelope: unknown };

/** Injected only for test isolation. The actual browser implementation uses atomic IndexedDB transactions. */
export type WebRecoveryDatabase = {
  read: () => Promise<StoredState>;
  chooseKey: (candidate: KeyRecord) => Promise<unknown>;
  reserve: (envelope: CipherEnvelope, keyId: string, isCurrent: () => boolean) => Promise<boolean>;
  clear: (revision: string, isCurrent: () => boolean) => Promise<boolean>;
};

const unavailable = () => new RecoveryStorageUnavailable();
function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}
function fromHex(value: string) {
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function validKey(value: unknown): value is KeyRecord {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f]{32}$/.test(value.id) ||
    !isRecord(value.key)
  )
    return false;
  const key = value.key as unknown as CryptoKey;
  return (
    key.type === 'secret' &&
    key.extractable === false &&
    key.algorithm?.name === 'AES-GCM' &&
    'length' in key.algorithm &&
    key.algorithm.length === 256 &&
    Array.isArray(key.usages) &&
    key.usages.includes('encrypt') &&
    key.usages.includes('decrypt')
  );
}
function validEnvelope(value: unknown): value is CipherEnvelope {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    value.version === 1 &&
    typeof value.iv === 'string' &&
    /^[0-9a-f]{24}$/.test(value.iv) &&
    typeof value.ciphertext === 'string' &&
    value.ciphertext.length >= 32 &&
    value.ciphertext.length <= 1024 &&
    value.ciphertext.length % 2 === 0 &&
    /^[0-9a-f]+$/.test(value.ciphertext)
  );
}
const revisionOf = (envelope: CipherEnvelope) => envelope.iv + ':' + envelope.ciphertext;

/** Actual encrypted storage, with a nonextractable per-origin key. No localStorage or plaintext fallback. */
export function createWebRecoveryBackend(
  db: WebRecoveryDatabase,
  crypto: Pick<Crypto, 'getRandomValues' | 'subtle'>
): RecoveryStorageBackend {
  const bytes = new TextEncoder();
  const additionalData = bytes.encode(AAD);
  async function acquireKey() {
    const candidate: KeyRecord = {
      id: toHex(crypto.getRandomValues(new Uint8Array(16))),
      key: await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]),
    };
    const stored = await db.chooseKey(candidate);
    if (!validKey(stored)) throw unavailable();
    return stored;
  }
  return {
    async read() {
      const { key, envelope } = await db.read();
      if (envelope === undefined) return null;
      if (!validKey(key) || !validEnvelope(envelope)) throw unavailable();
      try {
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: fromHex(envelope.iv), additionalData },
          key.key,
          fromHex(envelope.ciphertext)
        );
        return {
          raw: new TextDecoder('utf-8', { fatal: true }).decode(plaintext),
          revision: revisionOf(envelope),
        };
      } catch {
        throw unavailable();
      }
    },
    async reserveIfEmpty(raw, isCurrent) {
      if (!isCurrent()) return false;
      // Existing (even corrupted) ciphertext is never treated as empty.
      if ((await db.read()).envelope !== undefined || !isCurrent()) return false;
      const key = await acquireKey();
      if (!isCurrent()) return false;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData },
        key.key,
        bytes.encode(normalizeRecoveryRaw(raw))
      );
      if (!isCurrent()) return false;
      return db.reserve(
        { version: 1, iv: toHex(iv), ciphertext: toHex(new Uint8Array(ciphertext)) },
        key.id,
        isCurrent
      );
    },
    async clearIfSame(record, isCurrent) {
      if (!isCurrent()) return false;
      return db.clear(record.revision, isCurrent);
    },
  };
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let abandoned = false;
    const request = factory.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME))
        request.result.createObjectStore(STORE_NAME);
    };
    request.onblocked = () => {
      abandoned = true;
      reject(unavailable());
    };
    request.onerror = () => reject(unavailable());
    request.onsuccess = () => {
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
  });
}

/** Resolve only after the transaction commits; version changes and exceptions fail closed. */
async function transact<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore, result: (value: T) => void, abort: () => void) => void
): Promise<T> {
  const db = await open(factory);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      let value: T;
      let hasValue = false;
      const abort = () => {
        try {
          tx.abort();
        } catch {
          // Already retired by IndexedDB.
        }
        reject(unavailable());
      };
      tx.onabort = () => reject(unavailable());
      tx.onerror = () => reject(unavailable());
      tx.oncomplete = () => (hasValue ? resolve(value) : reject(unavailable()));
      try {
        work(
          tx.objectStore(STORE_NAME),
          (next) => {
            value = next;
            hasValue = true;
          },
          abort
        );
      } catch {
        abort();
      }
    });
  } finally {
    db.close();
  }
}

/** Cross-tab compare-and-set happens inside a real readwrite transaction, not a JS mutex. */
export function createIndexedDBRecoveryDatabase(factory: IDBFactory): WebRecoveryDatabase {
  return {
    read: () =>
      transact<StoredState>(factory, 'readonly', (store, result) => {
        const key = store.get(KEY_SLOT);
        const envelope = store.get(TOKEN_SLOT);
        envelope.onsuccess = () => result({ key: key.result, envelope: envelope.result });
      }),
    chooseKey: (candidate) =>
      transact(factory, 'readwrite', (store, result, abort) => {
        const key = store.get(KEY_SLOT);
        key.onsuccess = () => {
          try {
            if (key.result !== undefined) {
              result(key.result);
              return;
            }
            const existing = store.get(TOKEN_SLOT);
            existing.onsuccess = () => {
              try {
                if (existing.result !== undefined) {
                  // A missing key must never destroy an unresolved ciphertext.
                  abort();
                  return;
                }
                store.add(candidate, KEY_SLOT);
                result(candidate);
              } catch {
                abort();
              }
            };
          } catch {
            abort();
          }
        };
      }),
    reserve: (envelope, keyId, isCurrent) =>
      transact(factory, 'readwrite', (store, result, abort) => {
        const existing = store.get(TOKEN_SLOT);
        const key = store.get(KEY_SLOT);
        key.onsuccess = () => {
          try {
            if (
              existing.result !== undefined ||
              !validKey(key.result) ||
              key.result.id !== keyId ||
              !isCurrent()
            ) {
              result(false);
              return;
            }
            store.add(envelope, TOKEN_SLOT);
            result(true);
          } catch {
            abort();
          }
        };
      }),
    clear: (revision, isCurrent) =>
      transact(factory, 'readwrite', (store, result, abort) => {
        const existing = store.get(TOKEN_SLOT);
        existing.onsuccess = () => {
          try {
            if (
              !validEnvelope(existing.result) ||
              revisionOf(existing.result) !== revision ||
              !isCurrent()
            ) {
              result(false);
              return;
            }
            store.delete(TOKEN_SLOT);
            result(true);
          } catch {
            abort();
          }
        };
      }),
  };
}

/** Real web capability is explicit. Insecure origins and unsupported Crypto/IndexedDB fail closed. */
export function createRecoveryStorageBackend(): RecoveryStorageBackend {
  if (
    globalThis.isSecureContext !== true ||
    typeof globalThis.indexedDB === 'undefined' ||
    !globalThis.crypto?.subtle ||
    typeof globalThis.crypto.getRandomValues !== 'function'
  )
    throw unavailable();
  return createWebRecoveryBackend(
    createIndexedDBRecoveryDatabase(globalThis.indexedDB),
    globalThis.crypto
  );
}
