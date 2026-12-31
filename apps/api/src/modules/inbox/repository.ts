import {
  WorkspaceStatus,
  isWorkspaceRole,
  permissionsForRole,
  type Permission,
} from '@repo/contracts';
import {
  inboxChannels as channels,
  inboxChannelCredentials as credentials,
  inboxConversations as conversations,
  inboxContacts as contacts,
  inboxSendAttempts as attempts,
  customers,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Conversation, Message, Transaction } from './types';
import { actionState, normalize, preview } from './utils';

// Serialize identity resolution with connection changes.
export async function lockChannel(workspaceId: string, tx: Transaction, id: string) {
  const [channel] = await tx
    .select()
    .from(channels)
    .where(and(eq(channels.workspaceId, workspaceId), eq(channels.id, id)))
    .for('update');
  if (!channel) throw new Error('not_found');
  return channel;
}

// Find a send attempt the provider already accepted, the most advanced one first.
export async function acceptedAttempt(
  workspaceId: string,
  tx: Transaction | Database,
  messageId: string
) {
  const [found] = await tx
    .select()
    .from(attempts)
    .where(
      and(
        eq(attempts.workspaceId, workspaceId),
        eq(attempts.messageId, messageId),
        ne(attempts.status, 'failed')
      )
    )
    .orderBy(
      sql`case ${attempts.status} when 'read' then 2 when 'delivered' then 1 else 0 end desc`,
      desc(attempts.attempt)
    )
    .limit(1);
  return found;
}

// Require an active member before accepting member-specific commands.
export async function member(workspaceId: string, db: Database | Transaction, id: string) {
  const [row] = await db
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, id),
        isNull(workspaceMembers.removedAt)
      )
    );
  if (!row) throw new Error('not_found');
  return row;
}

const actorIdSchema = z.uuid();

// Confirm, inside the open transaction, that the real session user still acts as this active member of this active
// workspace and that the member's CURRENT stored role, narrowed by the permissions the request claimed, grants the
// permission. A write takes locks, always in this order: the workspace row, then the member row, both FOR SHARE, so a
// concurrent removal, rebinding, demotion or suspension waits for the write that is already authorised and is seen by the
// next. A read runs in a read-only repeatable-read snapshot, where row locks are not allowed, so it passes lock: false and
// the same check is made against the same snapshot as the data it then reads.
// A member that is gone, belongs to another user or sits in an inactive workspace is the same not-found the route
// layer gives a non-member; a role without the permission is forbidden.
export async function authorizeInboxActor(
  workspaceId: string,
  tx: Transaction,
  actor: { memberId: string; actorUserId: string; permissions: Permission[] },
  permission: Permission,
  { lock = true }: { lock?: boolean } = {}
) {
  const { memberId, actorUserId, permissions } = actor;
  if (![workspaceId, memberId, actorUserId].every((id) => actorIdSchema.safeParse(id).success))
    throw new Error('forbidden');
  const workspaceQuery = tx
    .select({ status: workspaces.status })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  const [workspace] = await (lock ? workspaceQuery.for('share') : workspaceQuery);
  if (!workspace || workspace.status !== WorkspaceStatus.ACTIVE)
    throw new Error('workspace_not_found');
  const memberQuery = tx
    .select({ role: workspaceMembers.role, joinedAt: workspaceMembers.joinedAt })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, actorUserId),
        isNull(workspaceMembers.removedAt)
      )
    );
  const [row] = await (lock ? memberQuery.for('share') : memberQuery);
  if (!row) throw new Error('workspace_not_found');
  if (!isWorkspaceRole(row.role)) throw new Error('forbidden');
  const granted = permissionsForRole(row.role);
  if (!permissions.includes(permission) || !granted.includes(permission))
    throw new Error('forbidden');
  return { role: row.role, joinedAt: row.joinedAt };
}

// Retain the provider identity reservation when removing credentials.
export function disconnect(workspaceId: string, db: Database, id: string) {
  return db.transaction(async (tx) => {
    await lockChannel(workspaceId, tx, id);
    await tx
      .delete(credentials)
      .where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.channelId, id)));
    await tx
      .update(channels)
      .set({ status: 'disconnected', updatedAt: new Date(), version: sql`version+1` })
      .where(and(eq(channels.workspaceId, workspaceId), eq(channels.id, id)));
  });
}

// Always lock the conversation before reserving a timeline position.
export async function lockThread(workspaceId: string, tx: Transaction, id: string) {
  const [row] = await tx
    .select()
    .from(conversations)
    .where(and(eq(conversations.workspaceId, workspaceId), eq(conversations.id, id)))
    .for('update');
  if (!row) throw new Error('not_found');
  return row;
}

// Allocate only inside a locked thread transaction.
export async function nextSequence(tx: Transaction) {
  const [row] = await tx
    .select({ seq: sql<string>`nextval('inbox_item_seq')::text` })
    .from(sql`(values(1)) as seed(n)`);
  return BigInt(row!.seq);
}

// Rebuild list fields without replaying arrival or reply side effects.
export async function previewFields(
  workspaceId: string,
  tx: Transaction,
  row: Conversation,
  msg: Message,
  templateName?: string
) {
  const [profile] = await tx
    .select({
      name: contacts.displayName,
      handle: contacts.handle,
      phone: contacts.phoneE164,
      customer: customers.displayName,
    })
    .from(contacts)
    .leftJoin(
      customers,
      and(
        eq(customers.workspaceId, workspaceId),
        eq(customers.id, contacts.customerId),
        isNull(customers.erasedAt)
      )
    )
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.id, row.contactId)));
  const lastMessagePreview = preview(msg.kind, msg.content, templateName);
  const searchText = normalize(
    [
      profile?.name,
      profile?.handle,
      profile?.phone?.replace(/\D/g, ''),
      profile?.customer,
      lastMessagePreview,
    ].join(' ')
  );
  return {
    lastMessagePreview,
    lastMessageKind: msg.kind,
    lastMessageDirection: msg.direction,
    searchText,
  };
}

// Refresh public projections without exposing notes or older customer data.
export async function project(
  workspaceId: string,
  tx: Transaction,
  row: Conversation,
  msg: Message,
  templateName?: string
) {
  if (msg.isPrivate) return;
  const fields = await previewFields(workspaceId, tx, row, msg, templateName);
  const time = msg.providerCreatedAt;
  if (msg.origin === 'customer') {
    row.lastIncomingSeq = msg.seq;
    if (!row.lastIncomingAt || time > row.lastIncomingAt) row.lastIncomingAt = time;
    if (row.status === 'resolved' || row.status === 'snoozed') {
      row.status = 'open';
      row.snoozedUntil = null;
    }
  } else if (msg.origin === 'native_echo' && (!row.lastIncomingAt || time >= row.lastIncomingAt))
    row.lastHumanReplySeq = msg.seq;
  await tx
    .update(conversations)
    .set({
      ...actionState(row),
      status: row.status,
      snoozedUntil: row.snoozedUntil,
      lastIncomingSeq: row.lastIncomingSeq,
      lastIncomingAt: row.lastIncomingAt,
      lastHumanReplySeq: row.lastHumanReplySeq,
      ...fields,
      sortAt: time > row.sortAt ? time : row.sortAt,
      version: row.version + 1,
      updatedAt: new Date(),
    })
    .where(and(eq(conversations.workspaceId, workspaceId), eq(conversations.id, row.id)));
}
