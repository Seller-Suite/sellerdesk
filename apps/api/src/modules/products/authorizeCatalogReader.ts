import {
  WorkspaceStatus,
  isWorkspaceRole,
  permissionsForRole,
  type WorkspaceRole,
} from '@repo/contracts';
import { workspaceMembers, workspaces } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { CATALOG_READ_PERMISSION } from './constants';
import { CatalogReadRefusal } from './errors';
import type { CatalogReadActor, CatalogReadTransaction } from './types';

const idSchema = z.uuid();

/**
 * Re-checks the exact session caller inside the read snapshot: the member row must belong to this user and workspace, must not be
 * removed, and the workspace must be active. The member's CURRENT stored role must grant products.read; the permissions the route
 * claimed can only narrow that, never widen it. A caller who is gone, rebound to another user or in an inactive workspace gets the
 * same not-found as a non-member (existence does not leak); a member without the permission is forbidden.
 */
export async function authorizeCatalogReader(
  tx: CatalogReadTransaction,
  actor: CatalogReadActor
): Promise<WorkspaceRole> {
  const { workspaceId, memberId, actorUserId, permissions } = actor;
  if (![workspaceId, memberId, actorUserId].every((id) => idSchema.safeParse(id).success)) {
    throw new CatalogReadRefusal('workspace_not_found');
  }
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, actorUserId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  if (!member) throw new CatalogReadRefusal('workspace_not_found');
  if (!isWorkspaceRole(member.role)) throw new CatalogReadRefusal('forbidden');
  if (
    !permissionsForRole(member.role).includes(CATALOG_READ_PERMISSION) ||
    !permissions.includes(CATALOG_READ_PERMISSION)
  ) {
    throw new CatalogReadRefusal('forbidden');
  }
  return member.role;
}
