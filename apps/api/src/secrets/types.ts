/** Identifies the exact stored value an envelope belongs to; it is bound into the ciphertext as additional authenticated data. */
export type SecretContext = {
  workspaceId: string;
  table: string;
  column: string;
  rowId: string;
};

/** The encryption keys: the current key encrypts, and the current and previous keys decrypt. */
export type SecretKeyring = {
  currentKeyId: string;
  keys: ReadonlyMap<string, Buffer>;
};

export type SecretBoxErrorCode =
  'invalid_config' | 'invalid_context' | 'invalid_envelope' | 'unknown_key' | 'decrypt_failed';

export type SecretBox = {
  encrypt: (plaintext: string, context: SecretContext) => string;
  decrypt: (envelope: string, context: SecretContext) => string;
};
