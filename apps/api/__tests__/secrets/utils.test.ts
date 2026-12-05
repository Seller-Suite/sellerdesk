import { randomBytes } from 'node:crypto';

import {
  createSecretBox,
  createSecretBoxFromEnv,
  createSecretKeyring,
  SecretBoxError,
  type SecretContext,
} from '../../src/secrets';

const KEY_A = randomBytes(32).toString('base64');
const KEY_B = randomBytes(32).toString('base64url');
const PLAINTEXT = 'EAAG-test-access-token-not-real';
const CONTEXT: SecretContext = {
  workspaceId: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  table: 'inbox_channel_credentials',
  column: 'access_token',
  rowId: '9b2f5d1c-7e34-4c1a-8f60-2a1b3c4d5e6f',
};

/** Builds a secret box whose current key is `keyId` and whose previous keys are the given list. */
function boxWith(encryptionKey: string, keyId: string, previousKeys?: string) {
  return createSecretBox(createSecretKeyring({ encryptionKey, keyId, previousKeys }));
}

/** Runs a function that must throw a SecretBoxError and returns the error. */
function catchSecretBoxError(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SecretBoxError);
    return error as SecretBoxError;
  }
  throw new Error('expected a SecretBoxError');
}

describe('secret box', () => {
  it('round-trips text and writes the v1 envelope format', () => {
    const box = boxWith(KEY_A, 'k1');
    const envelope = box.encrypt(PLAINTEXT, CONTEXT);
    const parts = envelope.split('.');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe('k1');
    expect(Buffer.from(parts[2] ?? '', 'base64url')).toHaveLength(12);
    expect(parts[3]).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(envelope).not.toContain(PLAINTEXT);
    expect(box.decrypt(envelope, CONTEXT)).toBe(PLAINTEXT);
  });

  it('round-trips empty and non-ASCII text', () => {
    const box = boxWith(KEY_A, 'k1');
    expect(box.decrypt(box.encrypt('', CONTEXT), CONTEXT)).toBe('');
    expect(box.decrypt(box.encrypt('टोकन-🔑', CONTEXT), CONTEXT)).toBe('टोकन-🔑');
  });

  it('uses a fresh nonce for every encryption', () => {
    const box = boxWith(KEY_A, 'k1');
    expect(box.encrypt(PLAINTEXT, CONTEXT)).not.toBe(box.encrypt(PLAINTEXT, CONTEXT));
  });

  it.each(['workspaceId', 'table', 'column', 'rowId'] as const)(
    'fails to decrypt when the %s in the context differs',
    (field) => {
      const box = boxWith(KEY_A, 'k1');
      const envelope = box.encrypt(PLAINTEXT, CONTEXT);
      const error = catchSecretBoxError(() =>
        box.decrypt(envelope, { ...CONTEXT, [field]: `${CONTEXT[field]}x` })
      );
      expect(error.code).toBe('decrypt_failed');
    }
  );

  it('fails when the ciphertext is tampered with', () => {
    const box = boxWith(KEY_A, 'k1');
    const [version, keyId, nonce, payload] = box.encrypt(PLAINTEXT, CONTEXT).split('.') as [
      string,
      string,
      string,
      string,
    ];
    const bytes = Buffer.from(payload, 'base64url');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    const tampered = [version, keyId, nonce, bytes.toString('base64url')].join('.');
    expect(catchSecretBoxError(() => box.decrypt(tampered, CONTEXT)).code).toBe('decrypt_failed');
  });

  it('fails when the nonce is tampered with', () => {
    const box = boxWith(KEY_A, 'k1');
    const [version, keyId, nonce, payload] = box.encrypt(PLAINTEXT, CONTEXT).split('.') as [
      string,
      string,
      string,
      string,
    ];
    const bytes = Buffer.from(nonce, 'base64url');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    const tampered = [version, keyId, bytes.toString('base64url'), payload].join('.');
    expect(catchSecretBoxError(() => box.decrypt(tampered, CONTEXT)).code).toBe('decrypt_failed');
  });

  it('decrypts with a previous key after rotation and encrypts with the new one', () => {
    const oldEnvelope = boxWith(KEY_A, 'k1').encrypt(PLAINTEXT, CONTEXT);
    const rotated = boxWith(KEY_B, 'k2', `k1:${KEY_A}`);
    expect(rotated.decrypt(oldEnvelope, CONTEXT)).toBe(PLAINTEXT);
    expect(rotated.encrypt(PLAINTEXT, CONTEXT).split('.')[1]).toBe('k2');
  });

  it('keeps the key state it was created with when the keyring changes later', () => {
    const keyring = createSecretKeyring({ encryptionKey: KEY_A, keyId: 'k1' });
    const box = createSecretBox(keyring);
    const mutableKeyring = keyring as { currentKeyId: string; keys: Map<string, Buffer> };
    mutableKeyring.keys.set('k2', Buffer.from(KEY_B, 'base64url'));
    mutableKeyring.currentKeyId = 'k2';

    const envelope = box.encrypt(PLAINTEXT, CONTEXT);
    expect(envelope.split('.')[1]).toBe('k1');
    expect(box.decrypt(envelope, CONTEXT)).toBe(PLAINTEXT);
  });

  it('fails for an unknown key ID', () => {
    const envelope = boxWith(KEY_A, 'k1').encrypt(PLAINTEXT, CONTEXT);
    expect(catchSecretBoxError(() => boxWith(KEY_B, 'k2').decrypt(envelope, CONTEXT)).code).toBe(
      'unknown_key'
    );
  });

  it('fails to decrypt with the same ID but different key material', () => {
    const envelope = boxWith(KEY_A, 'k1').encrypt(PLAINTEXT, CONTEXT);
    expect(catchSecretBoxError(() => boxWith(KEY_B, 'k1').decrypt(envelope, CONTEXT)).code).toBe(
      'decrypt_failed'
    );
  });

  it.each([
    ['empty text', ''],
    ['wrong version', 'v2.k1.AAAA.AAAA'],
    ['too few parts', 'v1.k1.AAAA'],
    ['too many parts', 'v1.k1.AAAA.AAAA.AAAA'],
    ['short nonce', 'v1.k1.AAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
    ['short payload', `v1.k1.${Buffer.alloc(12).toString('base64url')}.AAAA`],
  ])('rejects a malformed envelope: %s', (_label, envelope) => {
    expect(catchSecretBoxError(() => boxWith(KEY_A, 'k1').decrypt(envelope, CONTEXT)).code).toBe(
      'invalid_envelope'
    );
  });

  it.each([
    ['workspaceId', ''],
    ['table', 'a|b'],
    ['column', ''],
    ['rowId', 'x|y'],
  ] as const)('refuses an ambiguous or empty context field: %s=%j', (field, value) => {
    const box = boxWith(KEY_A, 'k1');
    expect(
      catchSecretBoxError(() => box.encrypt(PLAINTEXT, { ...CONTEXT, [field]: value })).code
    ).toBe('invalid_context');
  });

  it('never writes to the console and never puts secrets in error messages', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined)
    );
    const box = boxWith(KEY_A, 'k1');
    const envelope = box.encrypt(PLAINTEXT, CONTEXT);
    const error = catchSecretBoxError(() => box.decrypt(envelope, { ...CONTEXT, rowId: 'other' }));
    expect(error.message).not.toContain(PLAINTEXT);
    expect(error.message).not.toContain(KEY_A);
    expect(error.message).not.toContain(envelope);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

describe('createSecretKeyring', () => {
  it.each([
    ['a key that is too short', { encryptionKey: randomBytes(16).toString('base64'), keyId: 'k1' }],
    ['a key that is not base64', { encryptionKey: '!!not-base64!!', keyId: 'k1' }],
    ['a key ID with a dot', { encryptionKey: KEY_A, keyId: 'k.1' }],
    ['an empty key ID', { encryptionKey: KEY_A, keyId: '' }],
    ['a previous key without an ID', { encryptionKey: KEY_A, keyId: 'k1', previousKeys: KEY_B }],
    [
      'a previous key that repeats the current ID',
      { encryptionKey: KEY_A, keyId: 'k1', previousKeys: `k1:${KEY_B}` },
    ],
    [
      'a previous key that is too short',
      {
        encryptionKey: KEY_A,
        keyId: 'k1',
        previousKeys: `k0:${randomBytes(8).toString('base64')}`,
      },
    ],
  ])('rejects %s', (_label, config) => {
    expect(catchSecretBoxError(() => createSecretKeyring(config)).code).toBe('invalid_config');
  });

  it('accepts several previous keys, ignoring blanks', () => {
    const keyring = createSecretKeyring({
      encryptionKey: KEY_A,
      keyId: 'k3',
      previousKeys: ` k1:${KEY_B} , ,k2:${randomBytes(32).toString('base64')}`,
    });
    expect([...keyring.keys.keys()]).toEqual(['k3', 'k1', 'k2']);
  });
});

describe('createSecretBoxFromEnv', () => {
  it('builds a working box from the environment names', () => {
    const box = createSecretBoxFromEnv({
      INBOX_SECRETS_ENCRYPTION_KEY: KEY_A,
      INBOX_SECRETS_KEY_ID: 'k1',
    });
    expect(box.decrypt(box.encrypt(PLAINTEXT, CONTEXT), CONTEXT)).toBe(PLAINTEXT);
  });

  it.each([[{}], [{ INBOX_SECRETS_ENCRYPTION_KEY: KEY_A }], [{ INBOX_SECRETS_KEY_ID: 'k1' }]])(
    'fails when the key or its ID is missing: %j',
    (env) => {
      expect(catchSecretBoxError(() => createSecretBoxFromEnv(env)).code).toBe('invalid_config');
    }
  );
});
