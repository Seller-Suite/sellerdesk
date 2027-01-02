import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';

import { insertBillingAccount } from './billingFixtures';

export type QuickReplyMember = { memberId: string; userId: string };

export type QuickReplyTenant = {
  workspaceId: string;
  members: Record<WorkspaceRole, QuickReplyMember>;
  removedMember: QuickReplyMember;
};

/** Inserts a synthetic user and an active membership with the given role; removed ones carry a removal time. */
async function insertMember(
  db: Database,
  workspaceId: string,
  role: WorkspaceRole,
  removedAt: Date | null = null
): Promise<QuickReplyMember> {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: `${token}@example.test`, name: `TEST-ONLY ${role}`, username: `qr_${token}` })
    .returning({ id: users.id });
  const [member] = await db
    .insert(workspaceMembers)
    .values({
      workspaceId,
      displayName: `TEST-ONLY ${role}`,
      role,
      userId: user!.id,
      joinedAt: new Date(0),
      removedAt,
    })
    .returning({ id: workspaceMembers.id });
  return { memberId: member!.id, userId: user!.id };
}

/** Builds a synthetic workspace with one active member per role plus one removed member. */
export async function quickReplyTenant(db: Database): Promise<QuickReplyTenant> {
  const billingAccountId = await insertBillingAccount(db);
  const [workspace] = await db
    .insert(workspaces)
    .values({ billingAccountId, name: 'TEST-ONLY Quick replies' })
    .returning({ id: workspaces.id });
  const workspaceId = workspace!.id;
  const members = {
    [WorkspaceRole.OWNER]: await insertMember(db, workspaceId, WorkspaceRole.OWNER),
    [WorkspaceRole.ADMIN]: await insertMember(db, workspaceId, WorkspaceRole.ADMIN),
    [WorkspaceRole.MODERATOR]: await insertMember(db, workspaceId, WorkspaceRole.MODERATOR),
    [WorkspaceRole.AGENT]: await insertMember(db, workspaceId, WorkspaceRole.AGENT),
  };
  const removedMember = await insertMember(db, workspaceId, WorkspaceRole.MODERATOR, new Date(1));
  return { workspaceId, members, removedMember };
}
