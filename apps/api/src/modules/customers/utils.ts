import { CUSTOMER_DIRECTORY_NAME_MAX, countCodePoints } from '@repo/contracts';

const UUID_BYTES = 16;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Makes every LIKE metacharacter literal, including the chosen escape character. */
export function containsPattern(text: string): string {
  return '%' + text.replace(/[!%_]/g, '!$&') + '%';
}

/** Accepts a phone-like fragment of 3 to 15 digits with common display separators, else null. */
export function phoneDigitsFragment(text: string): string | null {
  if (!/^[+0-9(). -]+$/.test(text)) return null;
  const digits = text.replace(/[^0-9]/g, '');
  return digits.length >= 3 && digits.length <= 15 ? digits : null;
}

/**
 * Encodes the last row's sort key as base64url of the 16 id bytes followed by the name's UTF-8 bytes. There is
 * no JSON, so no escaping can inflate it: at most 16 + 480 bytes (120 code points of up to 4 bytes) before
 * base64. The cursor is only a position in the sort order. It is not authorization: the query that uses it is
 * still scoped to the live workspace and permission checks, and it is only ever sent in a body.
 */
export function encodeCustomerCursor(displayName: string, customerId: string): string {
  return Buffer.concat([
    Buffer.from(customerId.replaceAll('-', ''), 'hex'),
    Buffer.from(displayName, 'utf8'),
  ]).toString('base64url');
}

/**
 * Decodes a cursor into its sort key, or null when it is not exactly one this service could have issued.
 * ignoreBOM keeps a stored leading U+FEFF as part of the name instead of silently stripping it.
 */
export function decodeCustomerCursor(cursor: string): { displayName: string; id: string } | null {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.length <= UUID_BYTES) return null;
  const hex = bytes.subarray(0, UUID_BYTES).toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  let displayName: string;
  try {
    displayName = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(UUID_BYTES)
    );
  } catch {
    return null;
  }
  const points = countCodePoints(displayName);
  if (
    !UUID_PATTERN.test(id) ||
    points < 1 ||
    points > CUSTOMER_DIRECTORY_NAME_MAX ||
    displayName.includes('\u0000')
  )
    return null;
  // Only the exact encoding this service issues is accepted, so a tampered cursor never changes the sort key.
  return encodeCustomerCursor(displayName, id) === cursor ? { displayName, id } : null;
}
