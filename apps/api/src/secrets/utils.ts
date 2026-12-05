import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import {
  AAD_SEPARATOR,
  AUTH_TAG_BYTES,
  BASE64_KEY_PATTERN,
  CIPHER_ALGORITHM,
  ENVELOPE_SEPARATOR,
  ENVELOPE_VERSION,
  KEY_BYTES,
  KEY_ID_PATTERN,
  NONCE_BYTES,
  PREVIOUS_KEY_PAIR_SEPARATOR,
  PREVIOUS_KEYS_SEPARATOR,
} from './constants';
import type { SecretBox, SecretBoxErrorCode, SecretContext, SecretKeyring } from './types';

/** Error raised by the secret box; its message never contains plaintext, key material or ciphertext. */
export class SecretBoxError extends Error {
  readonly code: SecretBoxErrorCode;

  constructor(code: SecretBoxErrorCode) {
    super(`Secret box error: ${code}`);
    this.name = 'SecretBoxError';
    this.code = code;
  }
}

/** Decodes a base64 or base64url key into exactly 32 bytes, or fails without echoing the value. */
function decodeKey(value: string) {
  if (!BASE64_KEY_PATTERN.test(value)) throw new SecretBoxError('invalid_config');
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES) throw new SecretBoxError('invalid_config');
  return key;
}

/** Builds the keyring from the current key, its ID and the optional `keyId:key` list of previous keys. */
export function createSecretKeyring(config: {
  encryptionKey: string;
  keyId: string;
  previousKeys?: string;
}): SecretKeyring {
  if (!KEY_ID_PATTERN.test(config.keyId)) throw new SecretBoxError('invalid_config');
  const keys = new Map<string, Buffer>([[config.keyId, decodeKey(config.encryptionKey)]]);

  const previousEntries = (config.previousKeys ?? '')
    .split(PREVIOUS_KEYS_SEPARATOR)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of previousEntries) {
    const separatorIndex = entry.indexOf(PREVIOUS_KEY_PAIR_SEPARATOR);
    const previousId = entry.slice(0, separatorIndex);
    if (separatorIndex < 0 || !KEY_ID_PATTERN.test(previousId) || keys.has(previousId)) {
      throw new SecretBoxError('invalid_config');
    }
    keys.set(previousId, decodeKey(entry.slice(separatorIndex + 1)));
  }
  return { currentKeyId: config.keyId, keys };
}

/** Joins the context into the additional authenticated data; a delimiter inside a field is refused so the join is unambiguous. */
function buildAad(context: SecretContext) {
  const fields = [context.workspaceId, context.table, context.column, context.rowId];
  if (fields.some((field) => !field || field.includes(AAD_SEPARATOR))) {
    throw new SecretBoxError('invalid_context');
  }
  return Buffer.from(fields.join(AAD_SEPARATOR), 'utf8');
}

/** Creates a secret box that encrypts with the current key and decrypts with any key in the keyring. */
export function createSecretBox(keyring: SecretKeyring): SecretBox {
  // Copy the key state so a later change to the keyring cannot desync encrypt from decrypt.
  const currentKeyId = keyring.currentKeyId;
  const keys = new Map(keyring.keys);
  const currentKey = keys.get(currentKeyId);
  if (!currentKey) throw new SecretBoxError('invalid_config');
  const encryptionKey: Buffer = currentKey;

  // Encrypts text into a `v1.{keyId}.{nonce}.{ciphertext||tag}` envelope bound to the context.
  function encrypt(plaintext: string, context: SecretContext) {
    const aad = buildAad(context);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(CIPHER_ALGORITHM, encryptionKey, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const payload = Buffer.concat([ciphertext, cipher.getAuthTag()]);
    return [
      ENVELOPE_VERSION,
      currentKeyId,
      nonce.toString('base64url'),
      payload.toString('base64url'),
    ].join(ENVELOPE_SEPARATOR);
  }

  // Decrypts an envelope for the same context; any mismatch or tampering fails with a generic error.
  function decrypt(envelope: string, context: SecretContext) {
    const aad = buildAad(context);
    const parts = envelope.split(ENVELOPE_SEPARATOR);
    if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
      throw new SecretBoxError('invalid_envelope');
    }
    const [, keyId, nonceText, payloadText] = parts as [string, string, string, string];
    const key = keys.get(keyId);
    if (!key) throw new SecretBoxError('unknown_key');

    const nonce = Buffer.from(nonceText, 'base64url');
    const payload = Buffer.from(payloadText, 'base64url');
    if (nonce.length !== NONCE_BYTES || payload.length < AUTH_TAG_BYTES) {
      throw new SecretBoxError('invalid_envelope');
    }
    try {
      const decipher = createDecipheriv(CIPHER_ALGORITHM, key, nonce, {
        authTagLength: AUTH_TAG_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(payload.subarray(payload.length - AUTH_TAG_BYTES));
      return Buffer.concat([
        decipher.update(payload.subarray(0, payload.length - AUTH_TAG_BYTES)),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretBoxError('decrypt_failed');
    }
  }

  return { encrypt, decrypt };
}

/** Creates the secret box from the validated API environment; fails if the key and its ID are not both set. */
export function createSecretBoxFromEnv(env: {
  INBOX_SECRETS_ENCRYPTION_KEY?: string;
  INBOX_SECRETS_KEY_ID?: string;
  INBOX_SECRETS_PREVIOUS_KEYS?: string;
}) {
  if (!env.INBOX_SECRETS_ENCRYPTION_KEY || !env.INBOX_SECRETS_KEY_ID) {
    throw new SecretBoxError('invalid_config');
  }
  return createSecretBox(
    createSecretKeyring({
      encryptionKey: env.INBOX_SECRETS_ENCRYPTION_KEY,
      keyId: env.INBOX_SECRETS_KEY_ID,
      previousKeys: env.INBOX_SECRETS_PREVIOUS_KEYS,
    })
  );
}
