import {
  MAX_MINOR_UNITS,
  WorkspaceStatus,
  adjustOnHand,
  operationRecoveryTokenSchema,
} from '@repo/contracts';
import {
  productVariants,
  products,
  stockAdjustmentRequests,
  stockMovements,
  workspaces,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import { toFieldMessages } from '../../middleware/utils';
import {
  assertLegacyOperationKeyAvailable,
  lockOperationKey,
  OperationKeyAdmissionError,
  recoveryOperationKey,
} from '../operationRecovery/admission';
import type { LegacyOperationKeyMode } from '../operationRecovery/types';
import {
  executeRegisteredOperation,
  OperationRecoveryError,
  type RecoveryActor,
} from '../operationRecovery/service';
import { PRODUCT_MESSAGES, STOCK_ADJUSTMENT_KIND, STOCK_ADJUST_LOCK_NAMESPACE } from './constants';
import { ProductRequestError } from './errors';
import { catalogWritePolicy } from './policy';
import { adjustStockInputSchema, type AdjustStockInput } from './schema';
import type { AdjustStockRequest, AdjustStockResult, CatalogWritePolicy, Tx } from './types';
import {
  assertIdempotencyKey,
  authorizeActor,
  hashStockAdjustmentRequest,
  isUuid,
  toPublicAdjustedVariant,
  toPublicStockAdjustment,
} from './utils';

/** Parses the untrusted body with the strict schema; any failure is a field-level validation error. */
function parseInput(input: unknown): AdjustStockInput {
  const result = adjustStockInputSchema.safeParse(input);
  if (!result.success) {
    throw new ProductRequestError('validation_failed', toFieldMessages(result.error.issues));
  }
  return result.data;
}

/** The one refusal for a variant that is missing or belongs to another workspace, so the two look the same. */
function variantNotFound(): ProductRequestError {
  return new ProductRequestError('not_found', { variantId: PRODUCT_MESSAGES.VARIANT_NOT_FOUND });
}

/**
 * Returns the adjustment this key already recorded, or null. The same key with another request, member,
 * variant, quantity or reason is an idempotency conflict. Nothing is written, so a replay adds no movement
 * and does not touch the variant; the variant shown is its current stock.
 */
async function findReplay(
  tx: Tx,
  workspaceId: string,
  idempotencyKey: string,
  requestHash: string
): Promise<AdjustStockResult | null> {
  const [record] = await tx
    .select({
      requestHash: stockAdjustmentRequests.requestHash,
      movementId: stockAdjustmentRequests.movementId,
    })
    .from(stockAdjustmentRequests)
    .where(
      and(
        eq(stockAdjustmentRequests.workspaceId, workspaceId),
        eq(stockAdjustmentRequests.idempotencyKey, idempotencyKey)
      )
    );
  if (!record) {
    return null;
  }
  if (record.requestHash !== requestHash) {
    throw new ProductRequestError('idempotency_conflict');
  }
  const [movement] = await tx
    .select()
    .from(stockMovements)
    .where(
      and(eq(stockMovements.workspaceId, workspaceId), eq(stockMovements.id, record.movementId))
    );
  const [variant] = await tx
    .select()
    .from(productVariants)
    .where(
      and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, movement!.variantId))
    );
  return {
    adjustment: toPublicStockAdjustment(movement!),
    variant: toPublicAdjustedVariant(variant!),
    replayed: true,
  };
}

/**
 * Locks the variant's product `FOR SHARE` and then the variant `FOR UPDATE`, the same parent-before-child
 * order confirmation uses, so an adjustment cannot deadlock with one and a product archived before the lock
 * is seen. A variant that is missing or in another workspace is the same refusal; an archived product or
 * variant is refused with its own message. Returns the locked variant row.
 */
async function lockActiveVariant(tx: Tx, workspaceId: string, variantId: string) {
  const [owner] = await tx
    .select({ productId: productVariants.productId })
    .from(productVariants)
    .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, variantId)));
  if (!owner) {
    throw variantNotFound();
  }
  const [product] = await tx
    .select({ status: products.status })
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), eq(products.id, owner.productId)))
    .for('share');
  const [variant] = await tx
    .select()
    .from(productVariants)
    .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, variantId)))
    .for('update');
  if (!product || !variant) {
    throw variantNotFound();
  }
  if (product.status !== 'active' || variant.status !== 'active') {
    throw new ProductRequestError('stock_conflict', {
      variantId: PRODUCT_MESSAGES.VARIANT_ARCHIVED,
    });
  }
  return variant;
}

/**
 * Applies the signed quantity to the locked level and returns the new on-hand count. A result above the
 * stored maximum, or below what is reserved (which includes below zero), is refused with a message on the
 * quantity field; the contract's `adjustOnHand` then confirms the whole stock invariant.
 */
function nextOnHand(level: { onHand: number; reserved: number }, quantity: number): number {
  const wouldBe = level.onHand + quantity;
  if (wouldBe > MAX_MINOR_UNITS) {
    throw new ProductRequestError('stock_conflict', { quantity: PRODUCT_MESSAGES.STOCK_OVERFLOW });
  }
  if (wouldBe < level.reserved) {
    throw new ProductRequestError('stock_conflict', {
      quantity: PRODUCT_MESSAGES.STOCK_BELOW_RESERVED,
    });
  }
  return adjustOnHand({ onHand: level.onHand, reserved: level.reserved }, quantity).onHand;
}

/**
 * Writes the adjustment inside the open transaction; any throw rolls all of it back. Order: member share
 * lock and role check, key lock, replay lookup, product share lock, variant update lock, stock check,
 * variant update, movement, key record. Aware legacy takes the common admission and workspace
 * lock first; registered callers already hold those locks through executeRegisteredOperation.
 */
async function adjustInTransaction(
  tx: Tx,
  request: AdjustStockRequest,
  canWriteCatalog: CatalogWritePolicy,
  legacyKeyMode: LegacyOperationKeyMode = 'disabled'
): Promise<AdjustStockResult> {
  const { workspaceId, memberId, userId } = request.actor;
  const { idempotencyKey } = request;
  if (legacyKeyMode === 'recovery-aware') {
    const operationId =
      typeof idempotencyKey === 'string' ? recoveryOperationKey(idempotencyKey) : undefined;
    if (operationId) {
      if (![workspaceId, memberId, userId].every(isUuid))
        throw new ProductRequestError('forbidden');
      // Common first, before workspace/member or domain locks. No registry lookup yet.
      await lockOperationKey(tx, workspaceId, operationId, 'wait');
      const [workspace] = await tx
        .select({ status: workspaces.status })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .for('share');
      if (workspace?.status !== WorkspaceStatus.ACTIVE) throw new ProductRequestError('forbidden');
    }
  }
  await authorizeActor(tx, request, canWriteCatalog);
  assertIdempotencyKey(idempotencyKey);
  // Inspect the registry only once the existing actor and injected policy authorize the write.
  if (legacyKeyMode === 'recovery-aware')
    await assertLegacyOperationKeyAvailable(tx, {
      mode: legacyKeyMode,
      workspaceId,
      idempotencyKey,
    });
  const input = parseInput(request.input);
  if (!isUuid(request.variantId)) {
    throw variantNotFound();
  }

  // Postgres matches a uuid in any case, so the lock lowercases the workspace id; the key stays exact.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${STOCK_ADJUST_LOCK_NAMESPACE}:${workspaceId.toLowerCase()}:${idempotencyKey}`}, 0))`
  );
  const requestHash = hashStockAdjustmentRequest(workspaceId, memberId, request.variantId, input);
  const replay = await findReplay(tx, workspaceId, idempotencyKey, requestHash);
  if (replay) {
    return replay;
  }

  const locked = await lockActiveVariant(tx, workspaceId, request.variantId);
  const onHand = nextOnHand(locked, input.quantity);
  const [variant] = await tx
    .update(productVariants)
    .set({ onHand, version: sql`${productVariants.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(productVariants.workspaceId, workspaceId), eq(productVariants.id, locked.id)))
    .returning();
  const [movement] = await tx
    .insert(stockMovements)
    .values({
      workspaceId,
      variantId: locked.id,
      kind: STOCK_ADJUSTMENT_KIND,
      quantity: input.quantity,
      reason: input.reason,
      createdByMemberId: memberId,
    })
    .returning();
  await tx
    .insert(stockAdjustmentRequests)
    .values({ workspaceId, idempotencyKey, requestHash, movementId: movement!.id });
  return {
    adjustment: toPublicStockAdjustment(movement!),
    variant: toPublicAdjustedVariant(variant!),
    replayed: false,
  };
}

/**
 * Records one manual stock adjustment for an existing active variant in a single transaction, for an actor
 * whose active membership and stored role the database confirms and the injected policy allows. The
 * workspace comes from that membership, never from the body. The signed quantity changes on-hand stock only;
 * it can never take it below what is reserved, below zero or above the stored maximum. The adjustment is one
 * append-only movement attributed to the member, written with the key record in the same transaction: a retry
 * of the same request returns the original adjustment with `replayed` set and writes nothing, and the same
 * key with another member, variant or body is an `idempotency_conflict`. A refused request records nothing.
 */
export async function adjustStock(
  db: Database,
  request: AdjustStockRequest,
  canWriteCatalog: CatalogWritePolicy,
  options: Readonly<{ legacyKeyMode?: LegacyOperationKeyMode }> = {}
): Promise<AdjustStockResult> {
  const legacyKeyMode = options.legacyKeyMode ?? 'disabled';
  if (legacyKeyMode === 'disabled') {
    return db.transaction((tx) => adjustInTransaction(tx, request, canWriteCatalog));
  }
  if (legacyKeyMode !== 'recovery-aware') throw new ProductRequestError('forbidden');
  try {
    return await db.transaction(
      (tx) => adjustInTransaction(tx, request, canWriteCatalog, legacyKeyMode),
      { isolationLevel: 'read committed' }
    );
  } catch (error) {
    if (error instanceof OperationKeyAdmissionError) {
      throw new ProductRequestError(
        error.kind === 'invalid_scope' ? 'forbidden' : 'idempotency_conflict'
      );
    }
    throw error;
  }
}

/** Staged internal writer only; no route or default activation. The registered operation id is
 * the existing stock key, and the exact canonical movement/key and receipt commit in one transaction.
 * Use the existing products.write catalog policy, identical to the receipt's stored-role check. */
export async function adjustRegisteredStock(
  db: Database,
  request: {
    actor: RecoveryActor;
    variantId: string;
    input: unknown;
    token: unknown;
  }
): Promise<AdjustStockResult> {
  const { actor, variantId } = request;
  if (![actor.workspaceId, actor.memberId, actor.userId].every(isUuid)) {
    throw new ProductRequestError('forbidden');
  }
  const parsed = operationRecoveryTokenSchema.safeParse(request.token);
  if (!parsed.success) throw new OperationRecoveryError('invalid');
  const input = parseInput(request.input);
  if (!isUuid(variantId)) throw variantNotFound();
  const requestHash = hashStockAdjustmentRequest(
    actor.workspaceId,
    actor.memberId,
    variantId,
    input
  );
  return executeRegisteredOperation(
    db,
    actor,
    'stock_adjustment',
    parsed.data,
    requestHash,
    async (tx, operationId) => {
      const result = await adjustInTransaction(
        tx,
        { actor, variantId, idempotencyKey: operationId, input },
        catalogWritePolicy
      );
      if (result.replayed) throw new OperationRecoveryError('unavailable');
      return result;
    }
  );
}
