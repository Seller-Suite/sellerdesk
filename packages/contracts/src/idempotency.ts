/** The request header that makes a retried create return its first result instead of creating a second record. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/** Printable ASCII, 1 to 128 characters, matching the database length check. */
export const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,128}$/;
