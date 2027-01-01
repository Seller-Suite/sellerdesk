import {
  CUSTOMER_NOTES_PAGE_SIZE,
  customerNotesPageSchema,
  customerNotesRequestSchema,
  isWorkspaceRole,
  roleHasPermission,
  WorkspaceStatus,
  type CustomerNotesPage,
} from '@repo/contracts';
import {
  customers,
  customerNotes,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { READ_PERMISSION, READ_TRANSACTION } from './constants';
import { CustomerNotesError } from './errors';
import type { CustomerNotesScope, ReadCustomerNotesRequest } from './types';
import { decodeCustomerNotesCursor, encodeCustomerNotesCursor } from './utils';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
const uuid = z.uuid();

function validateClaim(scope: CustomerNotesScope) {
  if (
    ![scope.workspaceId, scope.customerId, scope.userId, scope.memberId].every(
      (id) => uuid.safeParse(id).success
    ) ||
    !isWorkspaceRole(scope.role) ||
    !scope.permissions.includes(READ_PERMISSION)
  )
    throw new CustomerNotesError('forbidden');
}

/** Every private row read occurs in the same snapshot as exact live session-member-role and customer checks. */
async function authorizeScope(tx: Transaction, scope: CustomerNotesScope) {
  const [actor] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, scope.workspaceId),
        eq(workspaceMembers.id, scope.memberId),
        eq(workspaceMembers.userId, scope.userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .limit(1);
  if (!actor) throw new CustomerNotesError('workspace');
  if (
    !isWorkspaceRole(actor.role) ||
    actor.role !== scope.role ||
    !roleHasPermission(actor.role, READ_PERMISSION)
  )
    throw new CustomerNotesError('forbidden');
  const [customer] = await tx
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.workspaceId, scope.workspaceId),
        eq(customers.id, scope.customerId),
        isNull(customers.erasedAt)
      )
    )
    .limit(1);
  if (!customer) throw new CustomerNotesError('not_found');
}

/** Fresh post-read scope check catches membership/customer retirement observed after the page snapshot. */
export async function verifyCustomerNotesScope(
  db: Database,
  scope: CustomerNotesScope
): Promise<void> {
  validateClaim(scope);
  await db.transaction(async (tx) => authorizeScope(tx, scope), READ_TRANSACTION);
}

/** Reads one indexed page newest first. No author name/id, mutation, provider or outbox dependency. */
export async function readCustomerNotes(
  db: Database,
  request: ReadCustomerNotesRequest
): Promise<CustomerNotesPage> {
  validateClaim(request);
  const input = customerNotesRequestSchema.safeParse(request.body);
  if (!input.success) throw new CustomerNotesError('invalid');
  if (
    input.data.expectedMemberId.toLowerCase() !== request.memberId.toLowerCase() ||
    input.data.expectedUserId.toLowerCase() !== request.userId.toLowerCase()
  )
    throw new CustomerNotesError('workspace');
  const { workspaceId, customerId, memberId } = request;
  const after =
    input.data.cursor === undefined ? null : decodeCustomerNotesCursor(input.data.cursor, request);
  if (input.data.cursor !== undefined && !after) throw new CustomerNotesError('invalid');
  return db.transaction(async (tx) => {
    await authorizeScope(tx, request);
    const rows = await tx
      .select({
        id: customerNotes.id,
        body: customerNotes.body,
        createdAt: customerNotes.createdAt,
        updatedAt: customerNotes.updatedAt,
      })
      .from(customerNotes)
      .where(
        and(
          eq(customerNotes.workspaceId, workspaceId),
          eq(customerNotes.customerId, customerId),
          after
            ? sql`(${customerNotes.createdAt}, ${customerNotes.id}) < (${after.createdAt}::timestamptz, ${after.id}::uuid)`
            : undefined
        )
      )
      .orderBy(desc(customerNotes.createdAt), desc(customerNotes.id))
      .limit(CUSTOMER_NOTES_PAGE_SIZE + 1);
    const items = rows.slice(0, CUSTOMER_NOTES_PAGE_SIZE).map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
    const last = items.at(-1);
    return customerNotesPageSchema.parse({
      workspaceId: workspaceId.toLowerCase(),
      customerId: customerId.toLowerCase(),
      memberId: memberId.toLowerCase(),
      items,
      nextCursor:
        rows.length > CUSTOMER_NOTES_PAGE_SIZE && last
          ? encodeCustomerNotesCursor({
              workspaceId: workspaceId.toLowerCase(),
              customerId: customerId.toLowerCase(),
              id: last.id,
              createdAt: last.createdAt,
            })
          : null,
    });
  }, READ_TRANSACTION);
}
