import { IDEMPOTENCY_KEY_PATTERN } from '@repo/contracts';

const HEX_RADIX = 16;
const KEY_BYTE_COUNT = 16;

/** Returns random bytes from the platform's secure source when it has one, and from Math.random otherwise. */
function randomBytes(): Uint8Array {
  const bytes = new Uint8Array(KEY_BYTE_COUNT);
  const secureCrypto = globalThis.crypto;
  if (typeof secureCrypto?.getRandomValues === 'function') {
    return secureCrypto.getRandomValues(bytes);
  }
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

/** Makes a fresh key: a random UUID where the runtime offers one, otherwise 128 random bits as hex. */
export function createIdempotencyKey(): string {
  const secureCrypto = globalThis.crypto;
  const key =
    typeof secureCrypto?.randomUUID === 'function'
      ? secureCrypto.randomUUID()
      : Array.from(randomBytes(), (byte) => byte.toString(HEX_RADIX).padStart(2, '0')).join('');
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new Error('Generated an idempotency key the API would reject.');
  }
  return key;
}

/** Turns a value into the same string whatever order its object keys were written in, so equal payloads match. */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([name, entry]) => `${JSON.stringify(name)}:${stableStringify(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export type IdempotentRequestKeys = {
  keyFor: (payload: unknown) => string;
  release: (payload: unknown, key: string) => void;
};

/**
 * Holds one key per distinct payload. The same payload keeps its key, so a retry after a timeout or a
 * dropped connection is recognised by the server; a changed payload gets its own key without discarding
 * the key of a submission that is still in flight.
 */
export function createIdempotentRequestKeys(): IdempotentRequestKeys {
  const keysByFingerprint = new Map<string, string>();

  return {
    /** Returns the key for this payload, creating one the first time the payload is seen. */
    keyFor(payload) {
      const fingerprint = stableStringify(payload);
      const existing = keysByFingerprint.get(fingerprint);
      if (existing) {
        return existing;
      }
      const key = createIdempotencyKey();
      keysByFingerprint.set(fingerprint, key);
      return key;
    },
    /** Forgets the key of a succeeded submission, and only that key, so other submissions keep theirs. */
    release(payload, key) {
      const fingerprint = stableStringify(payload);
      if (keysByFingerprint.get(fingerprint) === key) {
        keysByFingerprint.delete(fingerprint);
      }
    },
  };
}
