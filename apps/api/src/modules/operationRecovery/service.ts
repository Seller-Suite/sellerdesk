import { createHash } from 'node:crypto';

import {
  isWorkspaceRole,
  operationRecoveryFingerprintPreimage,
  operationRecoveryKindSchema,
  operationRecoveryResponseSchema,
  operationRecoveryTokenSchema,
  roleHasPermission,
  WorkspaceStatus,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
  type OperationRecoveryToken,
  type Permission,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { lockOperationKey } from './admission';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Receipt = typeof operationRecoveryReceipts.$inferSelect;
export type RecoveryActor = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
};
const uuid = z.uuid();
const operationPermission: Readonly<Record<OperationRecoveryKind, Permission>> = {
  manual_order_create: 'orders.create',
  product_create: 'products.write',
  stock_adjustment: 'products.write',
  payment_record: 'orders.recordPayment',
  refund_record: 'orders.recordRefund',
};

/** Canonical permission required to inspect or resolve a receipt for this operation. */
export function requiredRecoveryPermission(kind: OperationRecoveryKind): Permission {
  return operationPermission[kind];
}

export class OperationRecoveryError extends Error {
  constructor(readonly kind: 'forbidden' | 'unavailable' | 'invalid') {
    super(kind);
    this.name = 'OperationRecoveryError';
  }
}

function assertActorIdentifiers(actor: RecoveryActor) {
  if (![actor.workspaceId, actor.memberId, actor.userId].every((id) => uuid.safeParse(id).success))
    throw new OperationRecoveryError('forbidden');
}

/** Revalidates original live actor in the same transaction before any receipt access. */
async function authorize(tx: Tx, actor: RecoveryActor) {
  assertActorIdentifiers(actor);
  const [workspace] = await tx
    .select({ status: workspaces.status })
    .from(workspaces)
    .where(eq(workspaces.id, actor.workspaceId))
    .for('share');
  if (workspace?.status !== WorkspaceStatus.ACTIVE) throw new OperationRecoveryError('forbidden');
  const [member] = await tx
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, actor.workspaceId),
        eq(workspaceMembers.id, actor.memberId),
        eq(workspaceMembers.userId, actor.userId),
        isNull(workspaceMembers.removedAt)
      )
    )
    .for('share');
  if (!member || !isWorkspaceRole(member.role)) throw new OperationRecoveryError('forbidden');
  const role = member.role;
  return (kind: OperationRecoveryKind) => {
    const permission = requiredRecoveryPermission(kind);
    if (!actor.permissions.includes(permission) || !roleHasPermission(role, permission))
      throw new OperationRecoveryError('forbidden');
  };
}

/** Binds the original user and membership without retaining raw user id in the receipt table. */
function actorHash(actor: RecoveryActor) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'sellerset-operation-recovery-actor-v1',
        actor.workspaceId.toLowerCase(),
        actor.memberId.toLowerCase(),
        actor.userId.toLowerCase(),
      ])
    )
    .digest('hex');
}

/** Unknown is deliberately identical for absence, mismatch, contention or unverifiable outcomes. */
function unknown(token: OperationRecoveryToken): OperationRecoveryResponse {
  return operationRecoveryResponseSchema.parse({ ...token, status: 'unknown' });
}

/** Exposes only receipt status and exact actor-scope echo, never a result or business payload. */
function publicReceipt(row: Receipt): OperationRecoveryResponse {
  return operationRecoveryResponseSchema.parse({
    operationId: row.operationId,
    fingerprint: row.fingerprint,
    status: row.status,
    kind: row.kind,
    workspaceId: row.workspaceId,
    memberId: row.memberId,
  });
}

/** All receipt reads and locks use the exact original member, user digest and token. */
function exactReceipt(actor: RecoveryActor, token: OperationRecoveryToken) {
  return and(
    eq(operationRecoveryReceipts.workspaceId, actor.workspaceId),
    eq(operationRecoveryReceipts.memberId, actor.memberId),
    eq(operationRecoveryReceipts.actorHash, actorHash(actor)),
    eq(operationRecoveryReceipts.operationId, token.operationId),
    eq(operationRecoveryReceipts.fingerprint, token.fingerprint)
  );
}

/** Detects every historical spelling of a recovery UUID without adopting old receipts.
 * Case-insensitive collision detection is deliberately conservative; the actual commit proof
 * below still requires the exact canonical text key, actor, kind and hash. */
async function legacyKeyExists(tx: Tx, workspaceId: string, operationId: string) {
  const [order] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.workspaceId, workspaceId),
        sql`lower(${orders.idempotencyKey}) = ${operationId}`
      )
    );
  if (order) return true;
  const [product] = await tx
    .select({ id: productCreateRequests.productId })
    .from(productCreateRequests)
    .where(
      and(
        eq(productCreateRequests.workspaceId, workspaceId),
        sql`lower(${productCreateRequests.idempotencyKey}) = ${operationId}`
      )
    );
  if (product) return true;
  const [stock] = await tx
    .select({ id: stockAdjustmentRequests.movementId })
    .from(stockAdjustmentRequests)
    .where(
      and(
        eq(stockAdjustmentRequests.workspaceId, workspaceId),
        sql`lower(${stockAdjustmentRequests.idempotencyKey}) = ${operationId}`
      )
    );
  if (stock) return true;
  const [ledger] = await tx
    .select({ id: orderPaymentEntries.id })
    .from(orderPaymentEntries)
    .where(
      and(
        eq(orderPaymentEntries.workspaceId, workspaceId),
        sql`lower(${orderPaymentEntries.idempotencyKey}) = ${operationId}`
      )
    );
  return Boolean(ledger);
}

/** Confirms the exact operation's real canonical ledger/creation row in the writer transaction. */
async function legacyCommitExists(
  tx: Tx,
  actor: RecoveryActor,
  kind: OperationRecoveryKind,
  operationId: string,
  requestHash: string
) {
  const workspaceId = actor.workspaceId;
  if (kind === 'manual_order_create') {
    const [row] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.workspaceId, workspaceId),
          eq(orders.idempotencyKey, operationId),
          eq(orders.createdByMemberId, actor.memberId),
          eq(orders.requestHash, requestHash)
        )
      );
    return Boolean(row);
  }
  if (kind === 'product_create') {
    // Product idempotency hashes include the acting member; registration and the locked
    // original actor independently bind that legacy hash before the writer runs.
    const [row] = await tx
      .select({ id: productCreateRequests.productId })
      .from(productCreateRequests)
      .where(
        and(
          eq(productCreateRequests.workspaceId, workspaceId),
          eq(productCreateRequests.idempotencyKey, operationId),
          eq(productCreateRequests.requestHash, requestHash)
        )
      );
    return Boolean(row);
  }
  if (kind === 'stock_adjustment') {
    const [row] = await tx
      .select({ id: stockMovements.id })
      .from(stockAdjustmentRequests)
      .innerJoin(
        stockMovements,
        and(
          eq(stockMovements.workspaceId, stockAdjustmentRequests.workspaceId),
          eq(stockMovements.id, stockAdjustmentRequests.movementId)
        )
      )
      .where(
        and(
          eq(stockAdjustmentRequests.workspaceId, workspaceId),
          eq(stockAdjustmentRequests.idempotencyKey, operationId),
          eq(stockAdjustmentRequests.requestHash, requestHash),
          eq(stockMovements.kind, 'adjustment'),
          eq(stockMovements.createdByMemberId, actor.memberId)
        )
      );
    return Boolean(row);
  }
  const [row] = await tx
    .select({ id: orderPaymentEntries.id })
    .from(orderPaymentEntries)
    .where(
      and(
        eq(orderPaymentEntries.workspaceId, workspaceId),
        eq(orderPaymentEntries.idempotencyKey, operationId),
        eq(orderPaymentEntries.requestHash, requestHash),
        eq(orderPaymentEntries.recordedByMemberId, actor.memberId),
        eq(orderPaymentEntries.kind, kind === 'payment_record' ? 'payment' : 'refund')
      )
    );
  return Boolean(row);
}

/** Explicit pre-dispatch registration; existing keys are not silently adopted or replaced. */
export async function prepareOperation(
  db: Database,
  actor: RecoveryActor,
  kind: OperationRecoveryKind,
  token: OperationRecoveryToken
): Promise<OperationRecoveryResponse> {
  const parsed = operationRecoveryTokenSchema.parse(token);
  const validKind = operationRecoveryKindSchema.parse(kind);
  return db.transaction(async (tx) => {
    assertActorIdentifiers(actor);
    await lockOperationKey(tx, actor.workspaceId, parsed.operationId, 'wait');
    const requirePermission = await authorize(tx, actor);
    requirePermission(validKind);
    const [existing] = await tx
      .select()
      .from(operationRecoveryReceipts)
      .where(exactReceipt(actor, parsed))
      .for('update');
    if (existing) return existing.kind === validKind ? publicReceipt(existing) : unknown(parsed);
    if (await legacyKeyExists(tx, actor.workspaceId, parsed.operationId)) return unknown(parsed);
    const [inserted] = await tx
      .insert(operationRecoveryReceipts)
      .values({
        workspaceId: actor.workspaceId,
        memberId: actor.memberId,
        actorHash: actorHash(actor),
        ...parsed,
        kind: validKind,
        status: 'pending',
      })
      .onConflictDoNothing()
      .returning();
    if (inserted) return publicReceipt(inserted);

    // A concurrent same-scope registration may already exist, or another pending operation may
    // occupy the slot. Return only the original exact token's state, never someone else's receipt.
    const [concurrent] = await tx
      .select()
      .from(operationRecoveryReceipts)
      .where(exactReceipt(actor, parsed))
      .for('update');
    return concurrent?.kind === validKind ? publicReceipt(concurrent) : unknown(parsed);
  });
}

/** Passive status read: no lock on the receipt, no mutation, and no absent-as-safe inference. */
export async function readOperationStatus(
  db: Database,
  actor: RecoveryActor,
  token: OperationRecoveryToken
): Promise<OperationRecoveryResponse> {
  const parsed = operationRecoveryTokenSchema.parse(token);
  return db.transaction(async (tx) => {
    const requirePermission = await authorize(tx, actor);
    const [row] = await tx
      .select()
      .from(operationRecoveryReceipts)
      .where(exactReceipt(actor, parsed));
    if (!row) return unknown(parsed);
    requirePermission(row.kind);
    return publicReceipt(row);
  });
}

/**
 * An explicit fence on a registered operation. A writer holding the same row lock wins first;
 * contention is unknown, not permission to retry. An untracked legacy receipt is never adopted.
 * The common key try-lock precedes actor/receipt locks. Only use with all operation writers
 * integrated with the same guard; this route remains unmounted.
 */
export async function fenceOperation(
  db: Database,
  actor: RecoveryActor,
  token: OperationRecoveryToken
): Promise<OperationRecoveryResponse> {
  const parsed = operationRecoveryTokenSchema.parse(token);
  return db.transaction(async (tx) => {
    assertActorIdentifiers(actor);
    const acquired = await lockOperationKey(tx, actor.workspaceId, parsed.operationId, 'try');
    const requirePermission = await authorize(tx, actor);
    if (!acquired) return unknown(parsed);
    const [row] = await tx
      .select()
      .from(operationRecoveryReceipts)
      .where(exactReceipt(actor, parsed))
      .for('update', { skipLocked: true });
    if (!row) return unknown(parsed);
    requirePermission(row.kind);
    if (row.status !== 'pending') return publicReceipt(row);
    if (await legacyKeyExists(tx, actor.workspaceId, parsed.operationId)) return unknown(parsed);
    const [fenced] = await tx
      .update(operationRecoveryReceipts)
      .set({ status: 'definitive_not_committed' })
      .where(and(exactReceipt(actor, parsed), eq(operationRecoveryReceipts.status, 'pending')))
      .returning();
    if (!fenced) throw new OperationRecoveryError('unavailable');
    return publicReceipt(fenced);
  });
}

/**
 * Runs a real business mutation and completes its exact registration atomically. The writer supplies
 * its independently recomputed canonical legacy request hash; a client digest alone is not accepted.
 * The callback must use the supplied transaction and operation id, not open another transaction.
 * No terminal receipt causes a replay or returns a business result to this service.
 */
export async function executeRegisteredOperation<T>(
  db: Database,
  actor: RecoveryActor,
  kind: OperationRecoveryKind,
  token: OperationRecoveryToken,
  legacyRequestHash: string,
  write: (tx: Tx, operationId: string) => Promise<T>
): Promise<T> {
  const parsed = operationRecoveryTokenSchema.parse(token);
  const validKind = operationRecoveryKindSchema.parse(kind);
  const fingerprint = createHash('sha256')
    .update(operationRecoveryFingerprintPreimage(validKind, parsed.operationId, legacyRequestHash))
    .digest('hex');
  if (parsed.fingerprint !== fingerprint) throw new OperationRecoveryError('invalid');
  return db.transaction(async (tx) => {
    assertActorIdentifiers(actor);
    await lockOperationKey(tx, actor.workspaceId, parsed.operationId, 'wait');
    const requirePermission = await authorize(tx, actor);
    requirePermission(validKind);
    const [row] = await tx
      .select()
      .from(operationRecoveryReceipts)
      .where(exactReceipt(actor, parsed))
      .for('update');
    if (!row || row.kind !== validKind || row.status !== 'pending')
      throw new OperationRecoveryError('unavailable');
    if (await legacyKeyExists(tx, actor.workspaceId, parsed.operationId))
      throw new OperationRecoveryError('unavailable');
    const result = await write(tx, parsed.operationId);
    if (!(await legacyCommitExists(tx, actor, validKind, parsed.operationId, legacyRequestHash)))
      throw new OperationRecoveryError('unavailable');
    const [completed] = await tx
      .update(operationRecoveryReceipts)
      .set({ status: 'committed' })
      .where(and(exactReceipt(actor, parsed), eq(operationRecoveryReceipts.status, 'pending')))
      .returning({ status: operationRecoveryReceipts.status });
    if (completed?.status !== 'committed') throw new OperationRecoveryError('unavailable');
    return result;
  });
}
