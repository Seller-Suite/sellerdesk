import { createHmac, timingSafeEqual } from 'node:crypto';

import { HMAC_SHA256_HEX_LENGTH, HMAC_SHA256_PREFIX } from './constants';

/** Checks a `sha256=<hex>` signature header against an HMAC of the exact raw request bytes. */
export function verifyHmacSha256Signature(
  rawBody: ArrayBuffer | Uint8Array,
  secret: string,
  signatureHeader: string | null | undefined
) {
  if (!signatureHeader?.startsWith(HMAC_SHA256_PREFIX)) {
    return false;
  }
  const providedHex = signatureHeader.slice(HMAC_SHA256_PREFIX.length);
  if (providedHex.length !== HMAC_SHA256_HEX_LENGTH || !/^[0-9a-f]+$/i.test(providedHex)) {
    return false;
  }
  const expected = createHmac('sha256', secret)
    .update(rawBody instanceof Uint8Array ? rawBody : new Uint8Array(rawBody))
    .digest();
  return timingSafeEqual(expected, Buffer.from(providedHex, 'hex'));
}
