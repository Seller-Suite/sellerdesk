import { IDEMPOTENCY_KEY_PATTERN } from '@repo/contracts';

import { createIdempotencyKey, createIdempotentRequestKeys } from '../src';

const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');

/** Replaces the global crypto object for one test. */
function setCrypto(value: unknown) {
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true });
}

afterEach(() => {
  if (originalCrypto) {
    Object.defineProperty(globalThis, 'crypto', originalCrypto);
  } else {
    Reflect.deleteProperty(globalThis, 'crypto');
  }
  jest.restoreAllMocks();
});

describe('createIdempotencyKey', () => {
  it('uses randomUUID when the runtime has it', () => {
    setCrypto({ randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' });
    expect(createIdempotencyKey()).toBe('123e4567-e89b-42d3-a456-426614174000');
  });

  it('falls back to secure random bytes as 32 hex characters', () => {
    setCrypto({
      getRandomValues: (bytes: Uint8Array) => bytes.fill(171),
    });
    expect(createIdempotencyKey()).toBe('ab'.repeat(16));
  });

  it('falls back to Math.random when the runtime has no crypto', () => {
    Reflect.deleteProperty(globalThis, 'crypto');
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    expect(createIdempotencyKey()).toBe('80'.repeat(16));
  });

  it('always produces a key the API accepts, and a different one each time', () => {
    const keys = new Set(Array.from({ length: 50 }, () => createIdempotencyKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) {
      expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
    }
  });
});

describe('createIdempotentRequestKeys', () => {
  it('returns the same key for the same payload, whatever the property order', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ name: 'Acme', country: 'IN', description: undefined });
    expect(keys.keyFor({ country: 'IN', name: 'Acme' })).toBe(first);
  });

  it('returns a new key when the payload changes', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ name: 'Acme' });
    expect(keys.keyFor({ name: 'Acme Co' })).not.toBe(first);
  });

  it('treats nested and array values as part of the payload', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ tags: ['a', 'b'], extra: { x: 1 } });
    expect(keys.keyFor({ extra: { x: 1 }, tags: ['a', 'b'] })).toBe(first);
    expect(keys.keyFor({ extra: { x: 2 }, tags: ['a', 'b'] })).not.toBe(first);
    expect(keys.keyFor({ extra: { x: 1 }, tags: ['b', 'a'] })).not.toBe(first);
  });

  it('starts a new key after the key is released', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ name: 'Acme' });
    keys.release({ name: 'Acme' }, first);
    expect(keys.keyFor({ name: 'Acme' })).not.toBe(first);
  });

  it('keeps the key of another payload when one is released', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ name: 'A' });
    const second = keys.keyFor({ name: 'B' });
    keys.release({ name: 'A' }, first);
    expect(keys.keyFor({ name: 'B' })).toBe(second);
  });

  it('keeps the key of a newer submission when a stale key is released', () => {
    const keys = createIdempotentRequestKeys();
    const stale = keys.keyFor({ name: 'A' });
    keys.release({ name: 'A' }, stale);
    const newer = keys.keyFor({ name: 'A' });
    keys.release({ name: 'A' }, stale);
    expect(keys.keyFor({ name: 'A' })).toBe(newer);
  });

  it('returns the earlier key again when a payload comes back after another one', () => {
    const keys = createIdempotentRequestKeys();
    const first = keys.keyFor({ name: 'A' });
    keys.keyFor({ name: 'B' });
    expect(keys.keyFor({ name: 'A' })).toBe(first);
  });

  it('keeps separate keys per store', () => {
    expect(createIdempotentRequestKeys().keyFor({ a: 1 })).not.toBe(
      createIdempotentRequestKeys().keyFor({ a: 1 })
    );
  });
});
