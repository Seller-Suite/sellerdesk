import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type WorkspaceRole } from '@repo/contracts';
import { users, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq } from 'drizzle-orm';

import { readMemberRoster } from '../../src/modules/workspaceMembers/readMemberRoster';
import { insertBillingAccount } from './billingFixtures';

/** A synthetic member with the user behind them; every value is generated and fake. */
export type SyntheticMember = {
  memberId: string;
  userId: string;
  role: WorkspaceRole;
  displayName: string;
};

/** Creates an empty synthetic workspace and returns its id. */
export async function createSyntheticWorkspace(db: Database): Promise<string> {
  const billingAccountId = await insertBillingAccount(db);
  const [workspace] = await db
    .insert(workspaces)
    .values({ billingAccountId, name: 'Synthetic workspace' })
    .returning({ id: workspaces.id });
  return workspace!.id;
}

/** Adds a synthetic user and an active membership with the given role to the workspace. */
export async function addSyntheticMember(
  db: Database,
  workspaceId: string,
  role: WorkspaceRole,
  displayName = `Member ${randomUUID().slice(0, 6)}`
): Promise<SyntheticMember> {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: `${token}@example.test`, name: displayName, username: `u_${token}` })
    .returning({ id: users.id });
  const [member] = await db
    .insert(workspaceMembers)
    .values({ workspaceId, userId: user!.id, role, displayName })
    .returning({ id: workspaceMembers.id });
  return { memberId: member!.id, userId: user!.id, role, displayName };
}

/** The roster request a signed-in member makes; the claim is every permission, so the stored role alone decides what is granted. */
export function rosterRequest(
  workspaceId: string,
  viewer: SyntheticMember,
  overrides: Partial<Parameters<typeof readMemberRoster>[1]> = {}
): Parameters<typeof readMemberRoster>[1] {
  return {
    workspaceId,
    actorMemberId: viewer.memberId,
    actorUserId: viewer.userId,
    permissions: PERMISSIONS,
    writesEnabled: true,
    ...overrides,
  };
}

/** Reads the member's current version the way a client would: from the roster the acting member sees. */
export async function readVersion(
  db: Database,
  workspaceId: string,
  viewer: SyntheticMember,
  targetMemberId: string
): Promise<string> {
  const roster = await readMemberRoster(db, rosterRequest(workspaceId, viewer));
  const entry = roster.members.find((member) => member.id === targetMemberId);
  if (!entry) {
    throw new Error('The target member is not in the roster.');
  }
  return entry.version;
}

/** Reads the stored role and removal state of a member straight from the table. */
export async function readStoredMember(db: Database, memberId: string) {
  const [row] = await db
    .select({ role: workspaceMembers.role, removedAt: workspaceMembers.removedAt })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, memberId));
  return row;
}
