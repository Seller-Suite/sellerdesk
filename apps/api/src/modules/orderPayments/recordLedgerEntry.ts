import {
  IDEMPOTENCY_KEY_PATTERN,
  WorkspaceStatus,
  assertLedgerEntryAllowed,
  derivePaymentStatus,
  isWorkspaceRole,
  roleHasPermission,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import {
  orderPaymentEntries,
  orders,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import {
  LEDGER_ENTRY_PERMISSIONS,
  LEDGER_KEY_LOCK_PREFIX,
  LEDGER_MESSAGES,
  PAYMENT_CLOSED_ORDER_STATUSES,
  UUID_PATTERN,
} from './constants';
import { LedgerRequestError } from './errors';
import type { RecordLedgerEntryRequest, RecordLedgerEntryResult } from './types';
import {
  hashLedgerRequest,
  mapLedgerDatabaseError,
  parseLedgerEntryInput,
  toLedgerSummary,
  toPublicLedgerEntry,
} from './utils';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Confirms, inside the open transaction and before any order is read, that the acting member is still an
 * active member of this active workspace and that their stored role grants the permission this kind of entry
 * needs; the request's own permission snapshot can only narrow that. The member row is share-locked until the
 * transaction ends, so a concurrent removal or role change waits for this write, and a replay is held to the
 * same current authority as a new entry.
 */
async function authorizeActor(
  tx: Tx,
  workspaceId: string,
  memberId: string,
  kind: RecordLedgerEntryInput['kind']
): Promise<void> {
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share', { of: workspaceMembers });
  if (
    !member ||
    !isWorkspaceRole(member.role) ||
    !roleHasPermission(member.role, LEDGER_ENTRY_PERMISSIONS[kind])
  ) {
    throw new LedgerRequestError('forbidden');
  }
}

/** Loads the order's ledger amounts in recorded order. */
async function loadLedger(tx: Tx, workspaceId: string, orderId: string) {
  return tx
    .select()
    .from(orderPaymentEntries)
    .where(
      and(
        eq(orderPaymentEntries.workspaceId, workspaceId),
        eq(orderPaymentEntries.orderId, orderId)
      )
    )
    .orderBy(asc(orderPaymentEntries.recordedAt), asc(orderPaymentEntries.id));
}

/** Records the entry inside the open transaction: key lock, current-actor check (member share lock), order lock, replay, rules, insert. */
async function recordInTransaction(
  tx: Tx,
  request: RecordLedgerEntryRequest,
  input: RecordLedgerEntryInput,
  requestHash: string
): Promise<RecordLedgerEntryResult> {
  const { workspaceId, memberId, orderId, idempotencyKey } = request;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${LEDGER_KEY_LOCK_PREFIX}:${workspaceId}:${idempotencyKey}`}, 0))`
  );
  await authorizeActor(tx, workspaceId, memberId, input.kind);

  // Workspace-scoped row lock: another tenant's order and a missing order are the same not-found.
  const [order] = await tx
    .select()
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)))
    .for('update');
  if (!order) {
    throw new LedgerRequestError('not_found');
  }

  const [existing] = await tx
    .select()
    .from(orderPaymentEntries)
    .where(
      and(
        eq(orderPaymentEntries.workspaceId, workspaceId),
        eq(orderPaymentEntries.idempotencyKey, idempotencyKey)
      )
    );
  const entries = await loadLedger(tx, workspaceId, orderId);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new LedgerRequestError('idempotency_conflict');
    }
    return {
      entry: toPublicLedgerEntry(existing),
      ledger: toLedgerSummary(order.paymentStatus, order.totalMinor, entries),
      replayed: true,
    };
  }

  if (input.kind === 'payment' && PAYMENT_CLOSED_ORDER_STATUSES.includes(order.status)) {
    throw new LedgerRequestError('order_terminal', { orderId: LEDGER_MESSAGES.ORDER_TERMINAL });
  }
  assertLedgerEntryAllowed(order.totalMinor, entries, input);

  const [stored] = await tx
    .insert(orderPaymentEntries)
    .values({
      workspaceId,
      orderId,
      kind: input.kind,
      amountMinor: input.amountMinor,
      method: input.method,
      reference: input.reference ?? null,
      recordedByMemberId: memberId,
      idempotencyKey,
      requestHash,
    })
    .returning();

  // The AFTER INSERT trigger derived the status; read it back rather than trusting this process.
  const [updated] = await tx
    .select({ paymentStatus: orders.paymentStatus })
    .from(orders)
    .where(and(eq(orders.workspaceId, workspaceId), eq(orders.id, orderId)));
  const ledgerEntries = [...entries, stored!];
  if (updated!.paymentStatus !== derivePaymentStatus(order.totalMinor, ledgerEntries)) {
    throw new Error('order_payment_status_mismatch');
  }
  return {
    entry: toPublicLedgerEntry(stored!),
    ledger: toLedgerSummary(updated!.paymentStatus, order.totalMinor, ledgerEntries),
    replayed: false,
  };
}

/**
 * Records one manual payment or refund on an order in a single transaction. Workspace and member come
 * from the trusted caller and are re-checked (active member, workspace-scoped order); the order row is
 * locked, the pure ledger rules refuse an overpayment or a refund above the net paid, and the database
 * derives the payment status. A retried key returns the original entry; the same key with another
 * request, member or order is refused. No money moves: this only writes the seller's own record.
 */
export async function recordLedgerEntry(
  db: Database,
  request: RecordLedgerEntryRequest
): Promise<RecordLedgerEntryResult> {
  const { workspaceId, memberId, orderId, idempotencyKey } = request;
  if (!UUID_PATTERN.test(workspaceId) || !UUID_PATTERN.test(memberId)) {
    throw new LedgerRequestError('forbidden');
  }
  const input = parseLedgerEntryInput(request.input);
  if (!request.permissions.includes(LEDGER_ENTRY_PERMISSIONS[input.kind])) {
    throw new LedgerRequestError('forbidden');
  }
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new LedgerRequestError('validation_failed', {
      idempotencyKey: LEDGER_MESSAGES.IDEMPOTENCY_KEY_INVALID,
    });
  }
  if (!UUID_PATTERN.test(orderId)) {
    throw new LedgerRequestError('not_found');
  }
  const normalized = {
    ...request,
    workspaceId: workspaceId.toLowerCase(),
    memberId: memberId.toLowerCase(),
    orderId: orderId.toLowerCase(),
  };
  const requestHash = hashLedgerRequest(
    normalized.workspaceId,
    normalized.memberId,
    normalized.orderId,
    input
  );
  try {
    return await db.transaction((tx) => recordInTransaction(tx, normalized, input, requestHash));
  } catch (error) {
    throw mapLedgerDatabaseError(error);
  }
}
