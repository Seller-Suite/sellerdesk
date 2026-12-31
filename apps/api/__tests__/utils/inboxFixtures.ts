import { randomUUID } from 'node:crypto';
import { WorkspaceRole, type Permission } from '@repo/contracts';
import { type Database, workspaces, workspaceMembers, inboxChannels, users } from '@repo/database';
import { insertBillingAccount } from './billingFixtures';

// Remembers which session user each fixture member acts as, so a test can build a bound write input from a member id.
const actingUsers = new Map<string, string>();

/** The authenticated actor of a fixture member: its member id, the real user bound to it and the claimed permissions. */
export function actingAs(
  memberId: string,
  permissions: Permission[] = ['inbox.read', 'inbox.reply']
) {
  const actorUserId = actingUsers.get(memberId);
  if (!actorUserId) throw new Error('Unknown fixture member');
  return { memberId, actorUserId, permissions };
}

// Give each test tenant a separate active member and provider identity.
export async function inboxTenant(db: Database) {
  const billingAccountId = await insertBillingAccount(db);
  const [workspace] = await db
    .insert(workspaces)
    .values({ billingAccountId, name: 'Fixture' })
    .returning();
  const workspaceId = workspace!.id;
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Seller', username: 'seller_' + token })
    .returning();
  const [actor] = await db
    .insert(workspaceMembers)
    .values({
      workspaceId,
      displayName: 'Seller',
      role: WorkspaceRole.AGENT,
      userId: user!.id,
      joinedAt: new Date(0),
    })
    .returning();
  actingUsers.set(actor!.id, user!.id);
  const [channel] = await db
    .insert(inboxChannels)
    .values({
      workspaceId,
      displayName: 'Test',
      type: 'whatsapp',
      providerIdentityRef: randomUUID(),
      status: 'connected',
      isCoexistence: true,
      connectedAt: new Date(0),
    })
    .returning();
  return { workspaceId, memberId: actor!.id, userId: user!.id, channelId: channel!.id };
}
