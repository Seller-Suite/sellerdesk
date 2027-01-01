import {
  IDEMPOTENCY_KEY_PATTERN,
  WorkspaceStatus,
  assertLedgerEntryAllowed,
  derivePaymentStatus,
  isWorkspaceRole,
  operationRecoveryTokenSchema,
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
  assertLegacyOperationKeyAvailable,
  lockOperationKey,
  OperationKeyAdmissionError,
  recoveryOperationKey,
  type LegacyOperationKeyMode,
} from '../operationRecovery/admission';
import { executeRegisteredOperation, OperationRecoveryError } from '../operationRecovery/service';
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

/** Trusted server configuration, never a request-body switch. An enabled mode requires a token.
 * Legacy admission remains disabled by default until every concrete writer has adopted the common lock. */
export type LedgerRecoveryMode =
  { enabled: false; legacyKeyMode?: LegacyOperationKeyMode } | { enabled: true; token: unknown };

/**
 * Confirms, inside the open transaction and before any order is read, that the acting member is still an
 * active member of this active workspace, belongs to the authenticated user, and has the permission for
 * this kind of entry in both the stored role and the request snapshot. Both workspace and member rows
 * are share-locked until the transaction ends; revocation cannot race a write or an idempotent replay.
 */
async function authorizeActor(
  tx: Tx,
  request: RecordLedgerEntryRequest,
  kind: RecordLedgerEntryInput['kind']
): Promise<void> {
  const { workspaceId, memberId, userId, permissions } = request;
  const permission = LEDGER_ENTRY_PERMISSIONS[kind];
  if (!permissions.includes(permission)) throw new LedgerRequestError('forbidden');
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.id, memberId),
        eq(workspaceMembers.userId, userId),
        isNull(workspaceMembers.removedAt),
        eq(workspaces.status, WorkspaceStatus.ACTIVE)
      )
    )
    .for('share', { of: [workspaceMembers, workspaces] });
  if (!member || !isWorkspaceRole(member.role) || !roleHasPermission(member.role, permission)) {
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

/** Records the entry inside the open transaction: key lock, current-actor check (member and workspace share locks), order lock, replay, rules, insert. */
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
  await authorizeActor(tx, request, input.kind);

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
    throw new LedgerRequestError('order_terminal', {
      orderId: LEDGER_MESSAGES.ORDER_TERMINAL,
    });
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
 * Records one manual payment or refund on an order in a single transaction. Session user, workspace and
 * member come from the trusted caller and are re-checked (active actor, workspace-scoped order); the order row is
 * locked, the pure ledger rules refuse an overpayment or a refund above the net paid, and the database
 * derives the payment status. A retried key returns the original entry; the same key with another
 * request, member or order is refused in legacy mode. Recovery mode admits only a registered exact
 * token, commits the real ledger row and authoritative receipt in the same transaction, and never
 * replays a terminal receipt. No money moves: this only writes the seller's own record.
 */
export async function recordLedgerEntry(
  db: Database,
  request: RecordLedgerEntryRequest,
  recovery: LedgerRecoveryMode = { enabled: false }
): Promise<RecordLedgerEntryResult> {
  const { userId, workspaceId, memberId, orderId, idempotencyKey } = request;
  if (![userId, workspaceId, memberId].every((id) => UUID_PATTERN.test(id))) {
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
    userId: userId.toLowerCase(),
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
    if (recovery.enabled) {
      const parsed = operationRecoveryTokenSchema.safeParse(recovery.token);
      if (!parsed.success || parsed.data.operationId !== idempotencyKey) {
        throw new OperationRecoveryError('invalid');
      }
      // The original session actor and parsed input bind the existing canonical ledger hash.
      // No new hash convention, second transaction, or legacy fallthrough.
      const kind = input.kind === 'payment' ? 'payment_record' : 'refund_record';
      return await executeRegisteredOperation(
        db,
        normalized,
        kind,
        parsed.data,
        requestHash,
        async (tx, operationId) => {
          const result = await recordInTransaction(
            tx,
            { ...normalized, idempotencyKey: operationId },
            input,
            requestHash
          );
          // A legacy writer may have won the canonical key lock after initial receipt admission.
          // Never adopt its entry into the prepared receipt, even if its canonical hash matches.
          if (result.replayed) throw new OperationRecoveryError('unavailable');
          return result;
        }
      );
    }
    const mode = recovery.legacyKeyMode ?? 'disabled';
    const writeLegacy = async (tx: Tx) => {
      // Take the common admission lock first, but do not inspect the receipt registry before
      // current actor authorization. Otherwise a stale/forged actor could distinguish a registered
      // key from an absent key. The guard re-enters this transaction's already-held common lock.
      // Disabled and non-recovery keys keep the old domain/actor lock sequence unchanged.
      const operationId =
        mode === 'recovery-aware' ? recoveryOperationKey(idempotencyKey) : undefined;
      if (operationId) {
        await lockOperationKey(tx, normalized.workspaceId, operationId, 'wait');
        await authorizeActor(tx, normalized, input.kind);
      }
      await assertLegacyOperationKeyAvailable(tx, {
        mode,
        workspaceId: normalized.workspaceId,
        idempotencyKey,
      });
      return recordInTransaction(tx, normalized, input, requestHash);
    };
    // Preserve the exact old transaction configuration while the rollout is disabled.
    return mode === 'disabled'
      ? await db.transaction(writeLegacy)
      : await db.transaction(writeLegacy, { isolationLevel: 'read committed' });
  } catch (error) {
    if (error instanceof OperationKeyAdmissionError)
      throw new LedgerRequestError('idempotency_conflict');
    throw mapLedgerDatabaseError(error);
  }
}
