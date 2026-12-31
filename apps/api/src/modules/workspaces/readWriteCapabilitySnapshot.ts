import { isWorkspaceRole, WorkspaceStatus, type WorkspaceRole } from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';

/** One committed view of the caller's user, active membership, active workspace and persisted currency. */
export type WriteCapabilitySnapshot = {
  userId: string;
  workspaceId: string;
  memberId: string;
  role: WorkspaceRole;
  /** Absent only when a legacy finder could not supply it; the database reader always supplies it. */
  currency?: string;
};

/** Reads the snapshot for a user in a workspace, or null when any part of it is no longer live. */
export type WriteCapabilitySnapshotReader = (
  workspaceId: string,
  userId: string
) => Promise<WriteCapabilitySnapshot | null>;

/**
 * Builds the reader as one statement, so user, membership, workspace status and currency come from
 * the same database snapshot and cannot mix states from different moments of a concurrent change.
 */
export function createWriteCapabilitySnapshotReader(db: Database): WriteCapabilitySnapshotReader {
  return async function readWriteCapabilitySnapshot(workspaceId, userId) {
    const [row] = await db
      .select({
        userId: users.id,
        workspaceId: workspaces.id,
        memberId: workspaceMembers.id,
        role: workspaceMembers.role,
        currency: workspaces.currency,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          isNull(workspaceMembers.removedAt),
          eq(workspaces.status, WorkspaceStatus.ACTIVE)
        )
      );
    // An unknown stored role is not a live grant: fail closed rather than guess permissions.
    return row && isWorkspaceRole(row.role) ? { ...row, role: row.role } : null;
  };
}
