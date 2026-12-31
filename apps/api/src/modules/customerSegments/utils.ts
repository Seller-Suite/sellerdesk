import {
  CUSTOMER_DIRECTORY_NAME_MAX,
  CUSTOMER_DIRECTORY_TAG_MAX,
  countCodePoints,
} from '@repo/contracts';

const UUID_BYTES = 16;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Turns a canonical lower-case UUID into its 16 bytes. */
function uuidToBytes(id: string): Buffer {
  return Buffer.from(id.replaceAll('-', ''), 'hex');
}

/** Turns 16 bytes back into a canonical lower-case UUID, or null when they are not a well-formed one. */
function bytesToUuid(bytes: Uint8Array): string | null {
  const hex = Buffer.from(bytes).toString('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return UUID_PATTERN.test(id) ? id : null;
}

/** Decodes strict UTF-8 and returns the text only when it has 1..max code points and no NUL; else null. */
function decodeBoundedName(bytes: Uint8Array, max: number): string | null {
  let name: string;
  try {
    // ignoreBOM keeps a legitimate leading U+FEFF in a stored name instead of silently stripping it.
    name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const points = countCodePoints(name);
  return points < 1 || points > max || name.includes('\u0000') ? null : name;
}

/** Accepts only the canonical base64url spelling this service issues, so one position has one cursor. */
function decodeCanonical(cursor: string, minBytes: number): Buffer | null {
  const bytes = Buffer.from(cursor, 'base64url');
  return bytes.length > minBytes && bytes.toString('base64url') === cursor ? bytes : null;
}

/**
 * Encodes a member position as base64url of the 16 tag-id bytes, the 16 customer-id bytes and the name's UTF-8
 * bytes. It binds the position to the selected tag, so a cursor cannot be replayed against another tag. It is
 * only a position, not authorization: the query that uses it is still workspace- and permission-scoped.
 */
export function encodeSegmentCursor(
  tagId: string,
  displayName: string,
  customerId: string
): string {
  return Buffer.concat([
    uuidToBytes(tagId),
    uuidToBytes(customerId),
    Buffer.from(displayName, 'utf8'),
  ]).toString('base64url');
}

/** Decodes a member cursor for exactly the expected tag, or null when this service could not have issued it. */
export function decodeSegmentCursor(
  cursor: string,
  expectedTagId: string
): { displayName: string; id: string } | null {
  const bytes = decodeCanonical(cursor, UUID_BYTES * 2);
  if (!bytes) return null;
  const tagId = bytesToUuid(bytes.subarray(0, UUID_BYTES));
  const id = bytesToUuid(bytes.subarray(UUID_BYTES, UUID_BYTES * 2));
  const displayName = decodeBoundedName(
    bytes.subarray(UUID_BYTES * 2),
    CUSTOMER_DIRECTORY_NAME_MAX
  );
  return tagId === expectedTagId.toLowerCase() && id && displayName ? { displayName, id } : null;
}

/** Encodes a tag position as base64url of the 16 tag-id bytes then the tag name's UTF-8 bytes. */
export function encodeTagCursor(name: string, tagId: string): string {
  return Buffer.concat([uuidToBytes(tagId), Buffer.from(name, 'utf8')]).toString('base64url');
}

/** Decodes a tag cursor, or null when this service could not have issued it. */
export function decodeTagCursor(cursor: string): { name: string; id: string } | null {
  const bytes = decodeCanonical(cursor, UUID_BYTES);
  if (!bytes) return null;
  const id = bytesToUuid(bytes.subarray(0, UUID_BYTES));
  const name = decodeBoundedName(bytes.subarray(UUID_BYTES), CUSTOMER_DIRECTORY_TAG_MAX);
  return id && name ? { name, id } : null;
}
