import {
  isWorkspaceRole,
  permissionsForRole,
  WorkspaceStatus,
  type Permission,
} from '@repo/contracts';
import { workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { BUSINESS_SETTINGS_PERMISSION } from './constants';
import type { SettingsActor, SettingsAuthorization } from './types';

type Executor = Pick<Database, 'select'>;
const idSchema = z.uuid();

/**
 * Re-checks the exact caller against the database: the member row must belong to this user and this
 * workspace, must not be removed, and the workspace must be active. The member's current role must
 * grant `workspace.settings`; the permissions the route claimed can only narrow that, never widen it.
 * With `lock` (used by both the read and the write) the member row is share-locked until the transaction ends, so a removal or demotion
 * that completed first is seen and one that starts later waits. A caller who is no longer a member
 * of an active workspace is `not_found` (existence does not leak); a member without the permission
 * is `forbidden`.
 */
export async function authorizeSettingsActor(
  executor: Executor,
  actor: SettingsActor,
  { lock }: { lock: boolean }
): Promise<SettingsAuthorization> {
  const { workspaceId, actorUserId, actorMemberId, permissions } = actor;
  if (![workspaceId, actorUserId, actorMemberId].every((id) => idSchema.safeParse(id).success)) {
    return 'not_found';
  }

  const query = executor
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, actorMemberId),
        eq(workspaceMembers.userId, actorUserId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    );
  const [member] = lock ? await query.for('share', { of: workspaceMembers }) : await query;

  if (!member) return 'not_found';
  if (!isWorkspaceRole(member.role)) return 'forbidden';
  const granted: readonly Permission[] = permissionsForRole(member.role);
  return granted.includes(BUSINESS_SETTINGS_PERMISSION) &&
    permissions.includes(BUSINESS_SETTINGS_PERMISSION)
    ? 'allowed'
    : 'forbidden';
}
