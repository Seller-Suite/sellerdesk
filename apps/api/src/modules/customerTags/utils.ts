import { z } from 'zod';

import { CustomerTagError } from './errors';
import type { TagRequestActor } from './types';

const cursorSchema = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.uuid(),
  userId: z.uuid(),
  customerId: z.uuid().nullable(),
  customerVersion: z.int().min(1).nullable(),
  tagId: z.uuid(),
});
type Cursor = z.infer<typeof cursorSchema>;

/** Cursor payload consists only of ASCII UUIDs and integer revision. Use standard base64url without Node-only types. */
function encodeAscii(value: string): string {
  return btoa(value).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

/** Opaque cursor contains only scoped ids and version, never private names or search text. */
export function encodeTagCursor(
  actor: TagRequestActor,
  customerId: string | null,
  customerVersion: number | null,
  tagId: string
): string {
  return encodeAscii(
    JSON.stringify({
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      userId: actor.userId,
      customerId,
      customerVersion,
      tagId,
    })
  );
}

/** Validate canonical base64url encoding, exact actor and customer binding; version prevents mixed pages. */
export function decodeTagCursor(
  raw: string | undefined,
  actor: TagRequestActor,
  customerId: string | null,
  customerVersion: number | null
): Cursor | null {
  if (raw === undefined) return null;
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw))
    throw new CustomerTagError('validation_failed');
  let cursor: Cursor;
  try {
    const decoded = atob(raw.replaceAll('-', '+').replaceAll('_', '/'));
    if (encodeAscii(decoded) !== raw) throw new Error('Noncanonical cursor.');
    cursor = cursorSchema.parse(JSON.parse(decoded));
  } catch {
    throw new CustomerTagError('validation_failed');
  }
  if (
    cursor.workspaceId !== actor.workspaceId ||
    cursor.memberId !== actor.memberId ||
    cursor.userId !== actor.userId ||
    cursor.customerId !== customerId
  )
    throw new CustomerTagError('validation_failed');
  if (cursor.customerVersion !== customerVersion) throw new CustomerTagError('version_conflict');
  return cursor;
}

/** Project only verified actor identifiers, not its permissions. */
export function tagActor(actor: TagRequestActor) {
  return { workspaceId: actor.workspaceId, memberId: actor.memberId, userId: actor.userId };
}
