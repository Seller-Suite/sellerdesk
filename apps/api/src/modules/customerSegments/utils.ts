import { createHash } from 'node:crypto';

import {
  CUSTOMER_DIRECTORY_NAME_MAX,
  CUSTOMER_DIRECTORY_TAG_MAX,
  countCodePoints,
} from '@repo/contracts';

const UUID_BYTES = 16;
const CURSOR_VERSION = 2;
const CONTEXT_BYTES = 32;
const POSITION_OFFSET = 1 + CONTEXT_BYTES;
type CursorActor = { workspaceId: string; memberId: string; userId: string };
type SegmentCursorScope = CursorActor & { tagId: string; search?: string };

/** A filter fingerprint, not a signature or authorization token. Search text is not serialized in the cursor. */
function contextDigest(kind: 'tags' | 'search', scope: CursorActor, filter?: SegmentCursorScope) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        kind,
        scope.workspaceId.toLowerCase(),
        scope.memberId.toLowerCase(),
        scope.userId.toLowerCase(),
        filter?.tagId.toLowerCase() ?? null,
        filter?.search ?? null,
      ])
    )
    .digest();
}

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

/** A v2 position binds to the exact actor, workspace, tag and normalized search for which it was issued. */
export function encodeSegmentCursor(
  scope: SegmentCursorScope,
  displayName: string,
  customerId: string
): string {
  return Buffer.concat([
    Buffer.from([CURSOR_VERSION]),
    contextDigest('search', scope, scope),
    uuidToBytes(customerId),
    Buffer.from(displayName, 'utf8'),
  ]).toString('base64url');
}

/** Rejects stale filter/actor/workspace positions before the query; the cursor is never authorization. */
export function decodeSegmentCursor(
  cursor: string,
  scope: SegmentCursorScope
): { displayName: string; id: string } | null {
  const bytes = decodeCanonical(cursor, POSITION_OFFSET + UUID_BYTES);
  if (
    !bytes ||
    bytes[0] !== CURSOR_VERSION ||
    !bytes.subarray(1, POSITION_OFFSET).equals(contextDigest('search', scope, scope))
  ) {
    return null;
  }
  const id = bytesToUuid(bytes.subarray(POSITION_OFFSET, POSITION_OFFSET + UUID_BYTES));
  const displayName = decodeBoundedName(
    bytes.subarray(POSITION_OFFSET + UUID_BYTES),
    CUSTOMER_DIRECTORY_NAME_MAX
  );
  return id && displayName ? { displayName, id } : null;
}

/** Tag positions use a separate v2 scope and remain bound to the actor's workspace. */
export function encodeTagCursor(scope: CursorActor, name: string, tagId: string): string {
  return Buffer.concat([
    Buffer.from([CURSOR_VERSION]),
    contextDigest('tags', scope),
    uuidToBytes(tagId),
    Buffer.from(name, 'utf8'),
  ]).toString('base64url');
}

/** Refuses a cursor from a different workspace, member, user or endpoint. */
export function decodeTagCursor(
  cursor: string,
  scope: CursorActor
): { name: string; id: string } | null {
  const bytes = decodeCanonical(cursor, POSITION_OFFSET + UUID_BYTES);
  if (
    !bytes ||
    bytes[0] !== CURSOR_VERSION ||
    !bytes.subarray(1, POSITION_OFFSET).equals(contextDigest('tags', scope))
  ) {
    return null;
  }
  const id = bytesToUuid(bytes.subarray(POSITION_OFFSET, POSITION_OFFSET + UUID_BYTES));
  const name = decodeBoundedName(
    bytes.subarray(POSITION_OFFSET + UUID_BYTES),
    CUSTOMER_DIRECTORY_TAG_MAX
  );
  return id && name ? { name, id } : null;
}
