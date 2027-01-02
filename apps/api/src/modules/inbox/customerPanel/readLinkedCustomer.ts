import { inboxLinkedCustomerResponseSchema, permissionsForRole } from '@repo/contracts';
import {
  customers,
  inboxChannels,
  inboxContacts,
  inboxConversations,
  sessions,
  type Database,
} from '@repo/database';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';

import { CUSTOMER_DIRECTORY_READ_TRANSACTION } from '../../customers/constants';
import { readCustomerDirectoryDetailInSnapshot } from '../../customers/directory';
import { CustomerDirectoryError } from '../../customers/errors';
import { authorizeInboxActor } from '../repository';

import type { LinkedCustomerRead } from './types';

/** The thread-to-customer proof and existing bounded projection use the very same read-only snapshot. */
export async function readLinkedCustomer(db: Database, request: LinkedCustomerRead) {
  const {
    workspaceId,
    userId,
    memberId,
    conversationId,
    customerId,
    permissions,
    sessionId,
    sessionToken,
  } = request;
  return db.transaction(async (tx) => {
    const actor = await authorizeInboxActor(
      workspaceId,
      tx,
      { memberId, actorUserId: userId, permissions },
      'inbox.read',
      { lock: false }
    );
    if ([...permissionsForRole(actor.role)].sort().join(',') !== [...permissions].sort().join(','))
      throw new Error('forbidden');
    const liveSession = and(
      eq(sessions.id, sessionId),
      eq(sessions.userId, userId),
      eq(sessions.token, sessionToken),
      gt(sessions.expiresAt, sql`clock_timestamp()`)
    );
    const [session] = await tx.select({ id: sessions.id }).from(sessions).where(liveSession);
    if (!session) throw new Error('unauthorized');
    const [linked] = await tx
      .select({ id: customers.id })
      .from(inboxConversations)
      .innerJoin(
        inboxChannels,
        and(
          eq(inboxChannels.workspaceId, workspaceId),
          eq(inboxChannels.id, inboxConversations.channelId)
        )
      )
      .innerJoin(
        inboxContacts,
        and(
          eq(inboxContacts.workspaceId, workspaceId),
          eq(inboxContacts.channelId, inboxConversations.channelId),
          eq(inboxContacts.id, inboxConversations.contactId)
        )
      )
      .innerJoin(
        customers,
        and(
          eq(customers.workspaceId, workspaceId),
          eq(customers.id, inboxContacts.customerId),
          isNull(customers.erasedAt)
        )
      )
      .where(
        and(
          eq(inboxConversations.workspaceId, workspaceId),
          eq(inboxConversations.id, conversationId),
          eq(customers.id, customerId)
        )
      );
    if (!linked) throw new CustomerDirectoryError('not_found');
    const customer = await readCustomerDirectoryDetailInSnapshot(tx, request);
    const [stillLive] = await tx.select({ id: sessions.id }).from(sessions).where(liveSession);
    if (!stillLive) throw new Error('unauthorized');
    return inboxLinkedCustomerResponseSchema.parse({
      workspaceId,
      userId,
      memberId,
      sessionId,
      conversationId,
      customer,
    });
  }, CUSTOMER_DIRECTORY_READ_TRANSACTION);
}
