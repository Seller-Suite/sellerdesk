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

import { createOperationRecoveryRoutes } from '../../src/modules/operationRecovery/routes';
import {
  executeRegisteredOperation,
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import { buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { addCatalogMember, catalogTenant } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
const legacyHash = 'a'.repeat(64);
const alternateHash = 'b'.repeat(64);

/** Synthetic tokens only; no real business payload or actual provider is used. */
function tokenFor(kind: OperationRecoveryKind, requestHash = legacyHash): OperationRecoveryToken {
  const operationId = randomUUID();
  return {
    operationId,
    fingerprint: createHash('sha256')
      .update(operationRecoveryFingerprintPreimage(kind, operationId, requestHash))
      .digest('hex'),
  };
}

/** Real product rows and original legacy receipt, written inside the supplied transaction. */
async function writeProduct(
  tx: Tx,
  actor: RecoveryActor,
  operationId: string,
  requestHash = legacyHash
) {
  const [product] = await tx
    .insert(products)
    .values({
      workspaceId: actor.workspaceId,
      name: 'TEST-ONLY recovery product',
    })
    .returning();
  await tx.insert(productVariants).values({
    workspaceId: actor.workspaceId,
    productId: product!.id,
    salePriceMinor: 1000,
  });
  await tx.insert(productCreateRequests).values({
    workspaceId: actor.workspaceId,
    idempotencyKey: operationId,
    requestHash,
    productId: product!.id,
  });
  return product!.id;
}

/** Hold the real writer transaction after row-lock admission, without timers or mocked SQL. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('staged authoritative operation recovery on disposable Postgres', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let actor: RecoveryActor;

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
  });

  it('never infers terminal not-committed from an absent or wrong actor/token', async () => {
    const token = tokenFor('product_create');
    const unknown = { ...token, status: 'unknown' };
    expect(await readOperationStatus(db, actor, token)).toEqual(unknown);
    expect(await fenceOperation(db, actor, token)).toEqual(unknown);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
    const pending = {
      ...token,
      kind: 'product_create',
      status: 'pending',
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
    };
    expect(await prepareOperation(db, actor, 'product_create', token)).toEqual(pending);
    expect(await prepareOperation(db, actor, 'product_create', token)).toEqual(pending);
    const sameTenant = {
      ...(await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN)),
      permissions: actor.permissions,
    };
    const foreign = { ...(await catalogTenant(db)), permissions: actor.permissions };
    expect(await readOperationStatus(db, sameTenant, token)).toEqual(unknown);
    expect(await fenceOperation(db, sameTenant, token)).toEqual(unknown);
    expect(await readOperationStatus(db, foreign, token)).toEqual(unknown);
    const changed = { ...token, fingerprint: alternateHash };
    expect(await fenceOperation(db, actor, changed)).toEqual({ ...changed, status: 'unknown' });
    expect(await prepareOperation(db, actor, 'stock_adjustment', token)).toEqual(unknown);
    expect(await readOperationStatus(db, actor, token)).toEqual(pending);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
  });

  it('serializes concurrent different preparations to one pending operation per exact actor and kind', async () => {
    const a = tokenFor('product_create');
    const b = tokenFor('product_create');
    const got = await Promise.all([
      prepareOperation(db, actor, 'product_create', a),
      prepareOperation(db, actor, 'product_create', b),
    ]);
    expect(got.map((r) => r.status).sort()).toEqual(['pending', 'unknown']);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
    const admitted = got.find((r) => r.status === 'pending')!;
    expect(
      await prepareOperation(db, actor, 'product_create', {
        operationId: admitted.operationId,
        fingerprint: admitted.fingerprint,
      })
    ).toEqual(admitted);
    const otherKind = tokenFor('stock_adjustment');
    expect(await prepareOperation(db, actor, 'stock_adjustment', otherKind)).toMatchObject({
      status: 'pending',
    });
  });

  it('fences exact registered operation, refuses delayed writer and permits only a new operation', async () => {
    const token = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', token);
    const fenced = await fenceOperation(db, actor, token);
    expect(fenced).toMatchObject({ status: 'definitive_not_committed', ...token });
    expect(await fenceOperation(db, actor, token)).toEqual(fenced);
    expect(await prepareOperation(db, actor, 'product_create', token)).toEqual(fenced);
    const callback = jest.fn(async (tx: Tx, operationId: string) =>
      writeProduct(tx, actor, operationId)
    );
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, legacyHash, callback)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(callback).not.toHaveBeenCalled();
    expect(await db.select().from(productCreateRequests)).toEqual([]);
    expect(
      await prepareOperation(db, actor, 'product_create', tokenFor('product_create'))
    ).toMatchObject({ status: 'pending' });
  });

  it('returns unknown while an admitted writer holds the row, and actual commit wins over later fence', async () => {
    const token = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', token);
    const entered = deferred();
    const release = deferred();
    const writer = executeRegisteredOperation(
      db,
      actor,
      'product_create',
      token,
      legacyHash,
      async (tx, id) => {
        entered.resolve();
        await release.promise;
        return writeProduct(tx, actor, id);
      }
    );
    try {
      await Promise.race([entered.promise, writer]);
      expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
      expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'pending' });
      expect(await db.select().from(productCreateRequests)).toEqual([]);
    } finally {
      release.resolve();
      await writer;
    }
    const committed = await readOperationStatus(db, actor, token);
    expect(committed).toEqual({
      ...token,
      status: 'committed',
      kind: 'product_create',
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
    });
    expect(await fenceOperation(db, actor, token)).toEqual(committed);
    const duplicate = jest.fn(async () => undefined);
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, legacyHash, duplicate)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(duplicate).not.toHaveBeenCalled();
    expect(await db.select().from(productCreateRequests)).toHaveLength(1);
  });

  it('rolls back business rows and receipt on incomplete or failed mutation, never reports false commit', async () => {
    const token = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', token);
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, legacyHash, async (tx, id) => {
        await writeProduct(tx, actor, id);
        throw new Error('TEST-ONLY rollback');
      })
    ).rejects.toThrow('TEST-ONLY rollback');
    expect(await db.select().from(productCreateRequests)).toEqual([]);
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'pending' });
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, legacyHash, async (tx, id) => {
        await writeProduct(tx, actor, id, alternateHash);
      })
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(await db.select().from(productCreateRequests)).toEqual([]);
    const callback = jest.fn(async () => undefined);
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, alternateHash, callback)
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(callback).not.toHaveBeenCalled();
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', token, legacyHash, callback)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(await fenceOperation(db, actor, token)).toMatchObject({
      status: 'definitive_not_committed',
    });
  });

  it('never adopts old legacy receipts or fences an untracked key that appeared after registration', async () => {
    const old = tokenFor('product_create');
    await db.transaction((tx) => writeProduct(tx, actor, old.operationId));
    expect(await prepareOperation(db, actor, 'product_create', old)).toEqual({
      ...old,
      status: 'unknown',
    });
    expect(await fenceOperation(db, actor, old)).toEqual({ ...old, status: 'unknown' });
    const pending = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', pending);
    // Simulate a legacy writer that has not adopted the new guard. No activation is safe until
    // all such routes reject registered/fenced ids outside the shared atomic wrapper.
    await db.transaction((tx) => writeProduct(tx, actor, pending.operationId));
    expect(await fenceOperation(db, actor, pending)).toEqual({ ...pending, status: 'unknown' });
    const callback = jest.fn(async () => undefined);
    await expect(
      executeRegisteredOperation(db, actor, 'product_create', pending, legacyHash, callback)
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(callback).not.toHaveBeenCalled();
  });

  it('requires current actor permission, rejects removed actor even with old token', async () => {
    const token = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', token);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(readOperationStatus(db, actor, token)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await expect(fenceOperation(db, actor, token)).rejects.toMatchObject({ kind: 'forbidden' });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN, removedAt: new Date(), userId: null })
      .where(eq(workspaceMembers.id, actor.memberId));
    await expect(readOperationStatus(db, actor, token)).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect((await db.select().from(operationRecoveryReceipts))[0]?.status).toBe('pending');
  });

  it('accepts exact order, stock and separate payment/refund rows only inside the atomic wrapper', async () => {
    const orderToken = tokenFor('manual_order_create');
    await prepareOperation(db, actor, 'manual_order_create', orderToken);
    const orderId = await executeRegisteredOperation(
      db,
      actor,
      'manual_order_create',
      orderToken,
      legacyHash,
      async (tx, id) => {
        const built = buildOrder(tenant);
        const rows = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [order] = await tx
          .insert(orders)
          .values({
            ...built.order,
            idempotencyKey: id,
            requestHash: legacyHash,
            orderSequence: rows[0]!.allocate_order_sequence,
          })
          .returning();
        await tx.insert(orderItems).values(built.items(order!.id));
        return order!.id;
      }
    );
    expect(await readOperationStatus(db, actor, orderToken)).toMatchObject({
      status: 'committed',
      kind: 'manual_order_create',
    });

    const stockToken = tokenFor('stock_adjustment');
    await prepareOperation(db, actor, 'stock_adjustment', stockToken);
    await executeRegisteredOperation(
      db,
      actor,
      'stock_adjustment',
      stockToken,
      legacyHash,
      async (tx, id) => {
        await tx
          .update(productVariants)
          .set({ onHand: 11, version: sql`${productVariants.version} + 1` })
          .where(eq(productVariants.id, tenant.variantId));
        const [movement] = await tx
          .insert(stockMovements)
          .values({
            workspaceId: actor.workspaceId,
            variantId: tenant.variantId,
            kind: 'adjustment',
            quantity: 1,
            reason: 'TEST-ONLY stock correction',
            createdByMemberId: actor.memberId,
          })
          .returning();
        await tx.insert(stockAdjustmentRequests).values({
          workspaceId: actor.workspaceId,
          idempotencyKey: id,
          requestHash: legacyHash,
          movementId: movement!.id,
        });
      }
    );
    expect(await readOperationStatus(db, actor, stockToken)).toMatchObject({
      status: 'committed',
      kind: 'stock_adjustment',
    });

    for (const kind of ['payment_record', 'refund_record'] as const) {
      const token = tokenFor(kind);
      await prepareOperation(db, actor, kind, token);
      await executeRegisteredOperation(db, actor, kind, token, legacyHash, async (tx, id) => {
        await tx.insert(orderPaymentEntries).values({
          workspaceId: actor.workspaceId,
          orderId,
          kind: kind === 'payment_record' ? 'payment' : 'refund',
          amountMinor: 100,
          method: 'cash',
          recordedByMemberId: actor.memberId,
          idempotencyKey: id,
          requestHash: legacyHash,
        });
      });
      expect(await readOperationStatus(db, actor, token)).toMatchObject({
        status: 'committed',
        kind,
      });
    }
    expect(await db.select().from(orderPaymentEntries)).toHaveLength(2);
    expect(
      (await db.select().from(operationRecoveryReceipts)).every((r) => r.status === 'committed')
    ).toBe(true);
  });

  it('database rejects terminal insertion or identity/state rewrite, without guessing retention', async () => {
    const token = tokenFor('product_create');
    await prepareOperation(db, actor, 'product_create', token);
    const [row] = await db.select().from(operationRecoveryReceipts);
    await expect(
      db
        .insert(operationRecoveryReceipts)
        .values({ ...row!, operationId: randomUUID(), status: 'committed' })
    ).rejects.toThrow();
    await expect(
      db.update(operationRecoveryReceipts).set({ fingerprint: alternateHash, status: 'committed' })
    ).rejects.toThrow();
    await fenceOperation(db, actor, token);
    await expect(db.update(operationRecoveryReceipts).set({ status: 'pending' })).rejects.toThrow();
    expect(await readOperationStatus(db, actor, token)).toMatchObject({
      status: 'definitive_not_committed',
    });
  });

  it('staged routes default-off, reject wrong member, and keep known/unknown token response private', async () => {
    const getSessionUser = async () => ({ id: actor.userId, name: 'TEST-ONLY', role: 'user' });
    const findMembership = async () => ({ memberId: actor.memberId, role: WorkspaceRole.ADMIN });
    const services = { prepareOperation, readOperationStatus, fenceOperation };
    const gated = createOperationRecoveryRoutes({
      db,
      getSessionUser,
      findMembership,
      ...services,
    });
    const app = createOperationRecoveryRoutes({
      db,
      getSessionUser,
      findMembership,
      ...services,
      enabled: true,
      isPrepareKindEnabled: (kind) => kind === 'product_create',
    });
    const path = `/api/workspaces/${actor.workspaceId}/operation-recovery`;
    const token = tokenFor('product_create');
    const send = (target: typeof app, route: string, body: unknown) =>
      target.request(`${path}/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const prep = { ...token, kind: 'product_create', expectedMemberId: actor.memberId };
    expect((await send(gated, 'prepare', prep)).status).toBe(503);
    expect((await send(app, 'prepare', { ...prep, expectedMemberId: randomUUID() })).status).toBe(
      404
    );
    const opened = await send(app, 'prepare', prep);
    expect(opened.status).toBe(200);
    expect(opened.headers.get('cache-control')).toBe('private, no-store');
    expect(await opened.json()).toEqual({
      ...token,
      kind: 'product_create',
      status: 'pending',
      workspaceId: actor.workspaceId,
      memberId: actor.memberId,
    });
    const absent = tokenFor('stock_adjustment');
    expect(
      await (await send(app, 'status', { ...absent, expectedMemberId: actor.memberId })).json()
    ).toEqual({ ...absent, status: 'unknown' });
    expect(
      await (await send(app, 'fence', { ...token, expectedMemberId: actor.memberId })).json()
    ).toMatchObject({ status: 'definitive_not_committed' });
  });
});
