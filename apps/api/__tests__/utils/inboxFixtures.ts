import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { type Database, workspaces, workspaceMembers, inboxChannels, users } from '@repo/database';
import { insertBillingAccount } from './billingFixtures';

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
