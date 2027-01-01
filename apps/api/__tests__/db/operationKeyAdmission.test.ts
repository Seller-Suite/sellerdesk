import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orderItems,
  orderPaymentEntries,
  orders,
  productCreateRequests,
  productVariants,
  products,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import {
  assertLegacyOperationKeyAvailable,
  lockOperationKey,
} from '../../src/modules/operationRecovery/admission';
import {
  executeRegisteredOperation,
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import { buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const hash = 'a'.repeat(64);
function token(kind: OperationRecoveryKind, operationId = randomUUID()): OperationRecoveryToken {
  return {
    operationId,
    fingerprint: createHash('sha256')
      .update(operationRecoveryFingerprintPreimage(kind, operationId, hash))
      .digest('hex'),
  };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Observe an actual blocked advisory request in this disposable database, not a timing guess. */
async function waitForBlockedAdvisory(db: Database) {
  for (let n = 0; n < 200; n++) {
    const rows = await db.execute<{ waiting: boolean }>(sql`
      select exists (
        select 1 from pg_locks where locktype = 'advisory' and not granted
        and database = (select oid from pg_database where datname = current_database())
      ) as waiting
    `);
    if (rows[0]?.waiting) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('Expected a real blocked advisory request in this disposable database.');
}

/** Synthetic legacy rows use the same schema and request keys as real mutation writers. They do
 * not simulate production policy or authorize any concrete writer. The separate adoption tests
 * in each module must cover the actual writers and old locks. */
async function writeOrder(tx: Tx, tenant: OrderTenant, key: string) {
  const built = buildOrder(tenant);
  const rows = await tx.execute<{ allocate_order_sequence: number }>(
    sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
  );
  const [order] = await tx
    .insert(orders)
    .values({
      ...built.order,
      idempotencyKey: key,
      requestHash: hash,
      orderSequence: rows[0]!.allocate_order_sequence,
    })
    .returning();
  await tx.insert(orderItems).values(built.items(order!.id));
  return order!.id;
}
async function writeLegacy(
  tx: Tx,
  tenant: OrderTenant,
  kind: OperationRecoveryKind,
  key: string,
  ledgerOrderId: string
) {
  const { workspaceId, memberId, variantId } = tenant;
  if (kind === 'manual_order_create') return writeOrder(tx, tenant, key);
  if (kind === 'product_create') {
    const [product] = await tx
      .insert(products)
      .values({ workspaceId, name: 'TEST-ONLY admission product' })
      .returning();
    await tx
      .insert(productVariants)
      .values({ workspaceId, productId: product!.id, salePriceMinor: 1000 });
    await tx
      .insert(productCreateRequests)
      .values({ workspaceId, idempotencyKey: key, requestHash: hash, productId: product!.id });
    return product!.id;
  }
  if (kind === 'stock_adjustment') {
    await tx
      .update(productVariants)
      .set({ onHand: 11, version: sql`${productVariants.version} + 1` })
      .where(eq(productVariants.id, variantId));
    const [movement] = await tx
      .insert(stockMovements)
      .values({
        workspaceId,
        variantId,
        kind: 'adjustment',
        quantity: 1,
        reason: 'TEST-ONLY',
        createdByMemberId: memberId,
      })
      .returning();
    await tx
      .insert(stockAdjustmentRequests)
      .values({ workspaceId, idempotencyKey: key, requestHash: hash, movementId: movement!.id });
    return movement!.id;
  }
  const [entry] = await tx
    .insert(orderPaymentEntries)
    .values({
      workspaceId,
      orderId: ledgerOrderId,
      kind: kind === 'payment_record' ? 'payment' : 'refund',
      amountMinor: 100,
      method: 'cash',
      recordedByMemberId: memberId,
      idempotencyKey: key,
      requestHash: hash,
    })
    .returning();
  return entry!.id;
}

const kinds = [
  'manual_order_create',
  'product_create',
  'stock_adjustment',
  'payment_record',
  'refund_record',
] as const;

describe('cross-writer recovery operation admission in disposable PostgreSQL', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let actor: RecoveryActor;
  let ledgerOrderId: string;
  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId));
    actor = {
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      userId: tenant.userId,
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    ledgerOrderId = await db.transaction((tx) =>
      writeOrder(tx, tenant, 'synthetic-ledger-fixture')
    );
    // Refund acceptance requires a funded ledger. Seed a valid payment, not a fake balance.
    await db.insert(orderPaymentEntries).values({
      workspaceId: actor.workspaceId,
      orderId: ledgerOrderId,
      kind: 'payment',
      amountMinor: 200,
      method: 'cash',
      idempotencyKey: 'synthetic-seed-payment',
      recordedByMemberId: actor.memberId,
      requestHash: hash,
    });
  });

  it.each(kinds)(
    'serializes registration behind admitted %s then refuses to adopt its durable key',
    async (legacyKind) => {
      const attemptedKind =
        legacyKind === 'manual_order_create' ? 'payment_record' : 'manual_order_create';
      const t = token(attemptedKind);
      // Uppercase aliases use the same admission lock but retain their old text key and hash.
      const key = legacyKind === 'product_create' ? t.operationId.toUpperCase() : t.operationId;
      const admitted = deferred();
      const release = deferred();
      const writer = db.transaction(async (tx) => {
        await assertLegacyOperationKeyAvailable(tx, {
          mode: 'recovery-aware',
          workspaceId: actor.workspaceId,
          idempotencyKey: key,
        });
        // Simulate every old domain advisory as one distinct bigint lock after common admission.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${'legacy:' + legacyKind + ':' + key}, 0))`
        );
        admitted.resolve();
        await release.promise;
        return writeLegacy(tx, tenant, legacyKind, key, ledgerOrderId);
      });
      let preparing: Promise<unknown> | undefined;
      try {
        await Promise.race([admitted.promise, writer]);
        preparing = prepareOperation(db, actor, attemptedKind, t);
        await waitForBlockedAdvisory(db);
        expect(await fenceOperation(db, actor, t)).toEqual({ ...t, status: 'unknown' });
        expect(await readOperationStatus(db, actor, t)).toEqual({ ...t, status: 'unknown' });
      } finally {
        release.resolve();
        // Even a failed synthetic writer must not leave a waiting registration racing next fixture.
        await Promise.allSettled([writer, preparing]);
        await writer;
      }
      expect(await preparing).toEqual({ ...t, status: 'unknown' });
      const callback = jest.fn(async () => undefined);
      await expect(
        executeRegisteredOperation(db, actor, attemptedKind, t, hash, callback)
      ).rejects.toMatchObject({ kind: 'unavailable' });
      expect(callback).not.toHaveBeenCalled();
      expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
    }
  );

  it.each(kinds)(
    'refuses direct legacy admission for a %s registration in every terminal/pending state',
    async (kind) => {
      const t = token(kind);
      const direct = jest.fn(async (key: string) =>
        db.transaction(async (tx) => {
          await assertLegacyOperationKeyAvailable(tx, {
            mode: 'recovery-aware',
            workspaceId: actor.workspaceId,
            idempotencyKey: key,
          });
          return writeLegacy(tx, tenant, kind, key, ledgerOrderId);
        })
      );
      await expect(prepareOperation(db, actor, kind, t)).resolves.toMatchObject({
        status: 'pending',
      });
      await expect(direct(t.operationId)).rejects.toMatchObject({ kind: 'registered_key' });
      await expect(fenceOperation(db, actor, t)).resolves.toMatchObject({
        status: 'definitive_not_committed',
      });
      await expect(direct(t.operationId.toUpperCase())).rejects.toMatchObject({
        kind: 'registered_key',
      });
      const committed = token(kind);
      await prepareOperation(db, actor, kind, committed);
      await executeRegisteredOperation(db, actor, kind, committed, hash, (tx, id) =>
        writeLegacy(tx, tenant, kind, id, ledgerOrderId)
      );
      await expect(direct(committed.operationId)).rejects.toMatchObject({ kind: 'registered_key' });
      expect(
        (await db.select().from(operationRecoveryReceipts)).map((r) => r.status).sort()
      ).toEqual(['committed', 'definitive_not_committed']);
    }
  );

  it('a registered product key cannot enter the direct ledger or order writer even with different kind and legacy hash', async () => {
    const t = token('product_create');
    await prepareOperation(db, actor, 'product_create', t);
    for (const kind of ['payment_record', 'manual_order_create'] as const) {
      const callback = jest.fn(async (tx: Tx) =>
        writeLegacy(tx, tenant, kind, t.operationId, ledgerOrderId)
      );
      await expect(
        db.transaction(async (tx) => {
          await assertLegacyOperationKeyAvailable(tx, {
            mode: 'recovery-aware',
            workspaceId: actor.workspaceId,
            idempotencyKey: t.operationId,
          });
          await callback(tx);
        })
      ).rejects.toMatchObject({ kind: 'registered_key' });
      expect(callback).not.toHaveBeenCalled();
    }
    expect(await readOperationStatus(db, actor, t)).toMatchObject({
      kind: 'product_create',
      status: 'pending',
    });
  });

  it('a prior admitted rollback releases the same key; only new exact registration can then proceed', async () => {
    const t = token('product_create');
    const admitted = deferred();
    const release = deferred();
    const legacy = db.transaction(async (tx) => {
      await assertLegacyOperationKeyAvailable(tx, {
        mode: 'recovery-aware',
        workspaceId: actor.workspaceId,
        idempotencyKey: t.operationId,
      });
      await writeLegacy(tx, tenant, 'product_create', t.operationId, ledgerOrderId);
      admitted.resolve();
      await release.promise;
      throw new Error('TEST-ONLY prior rollback');
    });
    // Attach error observer immediately so the deterministic rollback does not become unhandled.
    const rolledBack = legacy.catch((error: unknown) => error);
    let preparing: Promise<unknown> | undefined;
    try {
      await Promise.race([admitted.promise, rolledBack]);
      preparing = prepareOperation(db, actor, 'product_create', t);
      await waitForBlockedAdvisory(db);
      expect(await fenceOperation(db, actor, t)).toEqual({ ...t, status: 'unknown' });
    } finally {
      release.resolve();
      await Promise.allSettled([rolledBack, preparing]);
    }
    expect(await rolledBack).toEqual(new Error('TEST-ONLY prior rollback'));
    expect(await preparing).toMatchObject({ status: 'pending' });
    expect(await db.select().from(productCreateRequests)).toEqual([]);
    await expect(
      db.transaction((tx) =>
        assertLegacyOperationKeyAvailable(tx, {
          mode: 'recovery-aware',
          workspaceId: actor.workspaceId,
          idempotencyKey: t.operationId,
        })
      )
    ).rejects.toMatchObject({ kind: 'registered_key' });
  });

  it('the same operation UUID in a different workspace does not wait on the first workspace', async () => {
    const other = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, other.memberId));
    const otherActor = {
      workspaceId: other.workspaceId,
      memberId: other.memberId,
      userId: other.userId,
      permissions: actor.permissions,
    };
    const t = token('product_create');
    const admitted = deferred();
    const release = deferred();
    const holding = db.transaction(async (tx) => {
      await lockOperationKey(tx, actor.workspaceId, t.operationId, 'wait');
      admitted.resolve();
      await release.promise;
    });
    try {
      await Promise.race([admitted.promise, holding]);
      expect(await fenceOperation(db, actor, t)).toEqual({ ...t, status: 'unknown' });
      expect(await prepareOperation(db, otherActor, 'product_create', t)).toMatchObject({
        status: 'pending',
        workspaceId: other.workspaceId,
      });
    } finally {
      release.resolve();
      await holding;
    }
  });

  it.each(['repeatable read', 'serializable'] as const)(
    'refuses a %s admission even without a receipt',
    async (isolationLevel) => {
      const t = token('product_create');
      await expect(
        db.transaction(
          (tx) =>
            assertLegacyOperationKeyAvailable(tx, {
              mode: 'recovery-aware',
              workspaceId: actor.workspaceId,
              idempotencyKey: t.operationId,
            }),
          { isolationLevel }
        )
      ).rejects.toMatchObject({ kind: 'unsupported_isolation' });
      expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
    }
  );
});
