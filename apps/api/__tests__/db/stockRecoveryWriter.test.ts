import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  productVariants,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import {
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import {
  adjustRegisteredStock,
  adjustStock,
} from '../../src/modules/productManagement/adjustStock';
import { STOCK_ADJUST_LOCK_NAMESPACE } from '../../src/modules/productManagement/constants';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { adjustStockInputSchema } from '../../src/modules/productManagement/schema';
import { hashStockAdjustmentRequest } from '../../src/modules/productManagement/utils';
import { addCatalogMember, catalogTenant, productBody } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const input = { quantity: 5, reason: '  TEST-ONLY supplier carton  ' };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Wait for an actual PG advisory lock: original bigint domain vs common two-int admission. */
async function waitForAdvisory(db: Database, domain: 1 | 2) {
  for (let n = 0; n < 200; n++) {
    const rows = await db.execute<{ waiting: boolean }>(sql`
      select exists (
        select 1 from pg_locks where locktype = 'advisory' and not granted
        and objsubid = ${domain}
        and database = (select oid from pg_database where datname = current_database())
      ) as waiting
    `);
    if (rows[0]?.waiting) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('Expected actual advisory lock wait in the disposable database.');
}

describe('staged canonical stock adjustment recovery writer (disposable PG)', () => {
  let test: TestDatabase;
  let db: Database;
  let actor: RecoveryActor;
  let variantId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    actor = {
      ...(await catalogTenant(db, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    const created = await createProduct(
      db,
      {
        actor,
        idempotencyKey: 'stock-recovery-seed',
        input: productBody({ variants: [{ sku: 'TEST-STOCK', salePriceMinor: 1000 }] }),
      },
      catalogWritePolicy
    );
    variantId = created.product.variants[0]!.id;
    await db
      .update(productVariants)
      .set({ onHand: 10, reserved: 4 })
      .where(eq(productVariants.id, variantId));
  });

  function registration(
    body: unknown = input,
    forActor = actor,
    operationId: string = randomUUID()
  ) {
    const hash = hashStockAdjustmentRequest(
      forActor.workspaceId,
      forActor.memberId,
      variantId,
      adjustStockInputSchema.parse(body)
    );
    const token: OperationRecoveryToken = {
      operationId,
      fingerprint: createHash('sha256')
        .update(operationRecoveryFingerprintPreimage('stock_adjustment', operationId, hash))
        .digest('hex'),
    };
    return { hash, token };
  }

  function registered(token: unknown, body: unknown = input, forActor = actor) {
    return adjustRegisteredStock(db, { actor: forActor, variantId, input: body, token });
  }

  function legacy(key: string, forActor = actor, aware = true, policy = catalogWritePolicy) {
    return adjustStock(db, { actor: forActor, variantId, idempotencyKey: key, input }, policy, {
      legacyKeyMode: aware ? 'recovery-aware' : 'disabled',
    });
  }

  async function snapshot() {
    const [variant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    return {
      level: { onHand: variant!.onHand, reserved: variant!.reserved, version: variant!.version },
      movements: await db.select().from(stockMovements),
      keys: await db.select().from(stockAdjustmentRequests),
    };
  }

  function holdDomain(key: string) {
    const entered = deferred();
    const release = deferred();
    const done = db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${STOCK_ADJUST_LOCK_NAMESPACE}:${actor.workspaceId.toLowerCase()}:${key}`}, 0))`
      );
      entered.resolve();
      await release.promise;
    });
    return { entered, release, done };
  }

  it('keeps default and aware ordinary exact-key replay unchanged with no recovery receipt', async () => {
    const before = await snapshot();
    const request = { actor, variantId, idempotencyKey: 'old-stock-key', input };
    const first = await adjustStock(db, request, catalogWritePolicy);
    expect(first.replayed).toBe(false);
    expect(await legacy(request.idempotencyKey)).toEqual({ ...first, replayed: true });
    const after = await snapshot();
    expect(after.level).toEqual({ onHand: 15, reserved: 4, version: before.level.version + 1 });
    expect(after.movements).toHaveLength(1);
    expect(after.keys).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });

  it('commits the exact normalized movement, key and receipt once, even with duplicate concurrent writers', async () => {
    const before = await snapshot();
    const { hash, token } = registration();
    expect(await prepareOperation(db, actor, 'stock_adjustment', token)).toMatchObject({
      status: 'pending',
    });
    const outcomes = await Promise.allSettled([registered(token), registered(token)]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { kind: 'unavailable' },
    });
    const after = await snapshot();
    expect(after.level).toEqual({ onHand: 15, reserved: 4, version: before.level.version + 1 });
    expect(after.movements).toHaveLength(1);
    expect(after.movements[0]).toMatchObject({
      kind: 'adjustment',
      quantity: 5,
      variantId,
      reason: 'TEST-ONLY supplier carton',
      createdByMemberId: actor.memberId,
    });
    expect(after.keys).toHaveLength(1);
    expect(after.keys[0]).toMatchObject({
      idempotencyKey: token.operationId,
      requestHash: hash,
      movementId: after.movements[0]!.id,
    });
    const committed = {
      ...token,
      kind: 'stock_adjustment',
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
      status: 'committed',
    };
    expect(await readOperationStatus(db, actor, token)).toEqual(committed);
    expect(await fenceOperation(db, actor, token)).toEqual(committed);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
    await expect(registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
    for (const key of [token.operationId, token.operationId.toUpperCase()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    }
    expect(await snapshot()).toEqual(after);
  });

  it('fences a delayed registered write conclusively and refuses aware legacy without touching stock', async () => {
    const before = await snapshot();
    const { token } = registration();
    await prepareOperation(db, actor, 'stock_adjustment', token);
    expect(await fenceOperation(db, actor, token)).toMatchObject({
      ...token,
      status: 'definitive_not_committed',
    });
    await expect(registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(legacy(token.operationId)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    expect(await snapshot()).toEqual(before);
  });

  it('refuses missing, changed or mismatched registration and current actor claims without mutation', async () => {
    const before = await snapshot();
    const { token } = registration();
    await expect(registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
    await prepareOperation(db, actor, 'stock_adjustment', token);
    await expect(registered({ ...token, fingerprint: '0'.repeat(64) })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(registered(token, { ...input, quantity: 6 })).rejects.toMatchObject({
      kind: 'invalid',
    });
    const wrongUser = { ...actor, userId: randomUUID() };
    await expect(registered(token, input, wrongUser)).rejects.toMatchObject({ kind: 'forbidden' });
    const other = {
      ...(await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    const wrongActorToken = registration(input, other, token.operationId).token;
    await expect(registered(wrongActorToken, input, other)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    await expect(registered(token, input, { ...actor, permissions: [] })).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(registered(token)).rejects.toMatchObject({ kind: 'forbidden' });
    for (const key of [token.operationId, randomUUID()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
    }
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(registered(token)).rejects.toMatchObject({ kind: 'forbidden' });
    for (const key of [token.operationId, randomUUID()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(legacy(key, wrongUser)).rejects.toMatchObject({ kind: 'forbidden' });
    }
    await db
      .update(workspaceMembers)
      .set({ removedAt: null })
      .where(eq(workspaceMembers.id, actor.memberId));
    for (const key of [token.operationId, randomUUID()]) {
      await expect(legacy(key, actor, true, () => false)).rejects.toMatchObject({
        kind: 'forbidden',
      });
    }
    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, actor.workspaceId));
    await expect(registered(token)).rejects.toMatchObject({ kind: 'forbidden' });
    for (const key of [token.operationId, randomUUID()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
    }
    expect(await snapshot()).toEqual(before);
    expect((await db.select().from(operationRecoveryReceipts)).map((r) => r.status)).toEqual([
      'pending',
    ]);
  });

  it('does not complete a receipt for a stock invariant failure and can fence it afterwards', async () => {
    const before = await snapshot();
    const body = { ...input, quantity: -7 };
    const { token } = registration(body);
    await prepareOperation(db, actor, 'stock_adjustment', token);
    await expect(registered(token, body)).rejects.toMatchObject({ kind: 'stock_conflict' });
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'pending' });
    expect(await fenceOperation(db, actor, token)).toMatchObject({
      status: 'definitive_not_committed',
    });
    expect(await snapshot()).toEqual(before);
  });

  it('rolls back the locked variant, movement and key if completing the receipt fails', async () => {
    const before = await snapshot();
    const { token } = registration();
    await prepareOperation(db, actor, 'stock_adjustment', token);
    await db.execute(
      sql`create function test_stock_receipt_fail() returns trigger language plpgsql as $test$ begin raise exception 'TEST-ONLY receipt completion refused'; end; $test$`
    );
    await db.execute(
      sql`create trigger test_stock_receipt_fail before update on operation_recovery_receipts for each row execute function test_stock_receipt_fail()`
    );
    try {
      await expect(registered(token)).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
      expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'pending' });
    } finally {
      await db.execute(sql`drop trigger test_stock_receipt_fail on operation_recovery_receipts`);
      await db.execute(sql`drop function test_stock_receipt_fail()`);
    }
    await expect(registered(token)).resolves.toMatchObject({ replayed: false });
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'committed' });
    const after = await snapshot();
    expect(after.level.onHand).toBe(15);
    expect(after.movements).toHaveLength(1);
    expect(after.keys).toHaveLength(1);
  });

  it('never admits a legacy key registered by a different actor or kind', async () => {
    const before = await snapshot();
    const other = {
      ...(await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    const { hash, token } = registration();
    const foreign = {
      ...token,
      fingerprint: createHash('sha256')
        .update(operationRecoveryFingerprintPreimage('product_create', token.operationId, hash))
        .digest('hex'),
    };
    expect(await prepareOperation(db, other, 'product_create', foreign)).toMatchObject({
      status: 'pending',
    });
    for (const key of [token.operationId, token.operationId.toUpperCase()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    }
    await expect(registered(token)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(await snapshot()).toEqual(before);
  });

  it('registered stock holds common admission before blocked domain; aware uppercase legacy waits then refuses', async () => {
    const { token } = registration();
    await prepareOperation(db, actor, 'stock_adjustment', token);
    const held = holdDomain(token.operationId);
    let writer: ReturnType<typeof registered> | undefined;
    let direct: Promise<unknown> | undefined;
    try {
      await Promise.race([held.entered.promise, held.done]);
      writer = registered(token);
      await waitForAdvisory(db, 1);
      direct = legacy(token.operationId.toUpperCase()).then(
        (value) => ({ unexpected: value }),
        (error: unknown) => error
      );
      await waitForAdvisory(db, 2);
      expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
    } finally {
      held.release.resolve();
      await Promise.allSettled([held.done, writer, direct]);
    }
    expect(await writer).toMatchObject({ replayed: false });
    expect(await direct).toMatchObject({ kind: 'idempotency_conflict' });
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'committed' });
    const after = await snapshot();
    expect(after.level.onHand).toBe(15);
    expect(after.movements).toHaveLength(1);
    expect(after.keys).toHaveLength(1);
  });

  it('aware uppercase legacy owns common first; concurrent prepare loses after its canonical write', async () => {
    const { token } = registration();
    const key = token.operationId.toUpperCase();
    const held = holdDomain(key);
    let writer: ReturnType<typeof legacy> | undefined;
    let preparing: ReturnType<typeof prepareOperation> | undefined;
    try {
      await Promise.race([held.entered.promise, held.done]);
      writer = legacy(key);
      await waitForAdvisory(db, 1);
      preparing = prepareOperation(db, actor, 'stock_adjustment', token);
      await waitForAdvisory(db, 2);
      expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
    } finally {
      held.release.resolve();
      await Promise.allSettled([held.done, writer, preparing]);
    }
    expect(await writer).toMatchObject({ replayed: false });
    expect(await preparing).toEqual({ ...token, status: 'unknown' });
    const after = await snapshot();
    expect(after.level.onHand).toBe(15);
    expect(after.movements).toHaveLength(1);
    expect(after.keys).toHaveLength(1);
    expect(after.keys[0]?.idempotencyKey).toBe(key);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });
});
