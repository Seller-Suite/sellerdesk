import { createHash } from 'node:crypto';

import { isWorkspaceRole, type WorkspaceRole } from '@repo/contracts';
import { workspaceMembers } from '@repo/database';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

/**
 * The opaque per-member version: microseconds since the epoch of `updated_at`, as exact text. Every
 * role change or removal writes a new `updated_at`, so a stale caller cannot swap over a newer state.
 */
export const MEMBER_VERSION_SQL = sql<string>`(floor(extract(epoch from ${workspaceMembers.updatedAt}) * 1000000))::bigint::text`;

/** Narrows a stored role string to a known role, failing loudly if the database holds anything else. */
export function toKnownRole(role: string): WorkspaceRole {
  if (!isWorkspaceRole(role)) {
    throw new Error('A workspace membership holds an unknown role.');
  }
  return role;
}

/** Hashes what makes a request the same request, so only an identical retry may replay a key. */
export function hashMemberRequest(
  kind: 'change_role' | 'remove',
  workspaceId: string,
  actorMemberId: string,
  targetMemberId: string,
  detail: readonly string[]
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        kind,
        workspaceId.toLowerCase(),
        actorMemberId.toLowerCase(),
        targetMemberId.toLowerCase(),
        ...detail,
      ])
    )
    .digest('hex');
}

/** The audit metadata of one administration request; ids, roles and the key only, never names or contact details. */
export const memberAuditMetadataSchema = z.object({
  idempotencyKey: z.string(),
  requestHash: z.string(),
  fromRole: z.string(),
  toRole: z.string().optional(),
  resultVersion: z.string().optional(),
});
export type MemberAuditMetadata = z.infer<typeof memberAuditMetadataSchema>;
