import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { type Database, users, workspaceMembers } from '@repo/database';
import { receive } from '../../src/modules/inbox/messages';

// Adds a synthetic member to a workspace; `removed` creates a member whose membership has already ended.
export async function addMember(
  db: Database,
  workspaceId: string,
  options: { role?: WorkspaceRole; displayName?: string; removed?: boolean } = {}
) {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Teammate', username: 'mate_' + token })
    .returning();
  const [member] = await db
    .insert(workspaceMembers)
    .values({
      workspaceId,
      displayName: options.displayName ?? 'Teammate ' + token.slice(0, 4),
      role: options.role ?? WorkspaceRole.AGENT,
      userId: user!.id,
      joinedAt: new Date(1),
      removedAt: options.removed ? new Date(2) : null,
    })
    .returning();
  return member!.id;
}

// Receives one synthetic customer message so the workspace has a real conversation to assign.
export async function addConversation(
  db: Database,
  workspaceId: string,
  channelId: string,
  identityRef = '919000000001'
) {
  const row = await receive(workspaceId, db, {
    channelId,
    identityRef,
    kind: 'text',
    content: 'Synthetic hello',
    providerMessageId: randomUUID(),
    origin: 'customer',
    providerCreatedAt: new Date('2026-05-01T19:00:00Z'),
  });
  if (row.status !== 'inserted') throw new Error('Synthetic receipt failed');
  return row.conversationId;
}
