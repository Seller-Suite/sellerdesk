import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  orders,
  orderItems,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { lockOperationKey } from '../../src/modules/operationRecovery/admission';

import {
  fenceOperation,
  prepareOperation,
  readOperationStatus,
} from '../../src/modules/operationRecovery/service';
import {
  createManualOrder,
  createRegisteredManualOrder,
} from '../../src/modules/orders/createOrder';
import type { CreateOrderRequest } from '../../src/modules/orders/types';
import { hashOrderRequest, normalizeOrderInput } from '../../src/modules/orders/utils';
import { orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createRecoveryReadHarness } from '../utils/recoverySdkHarness';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('staged recovery-registered canonical manual writer (disposable Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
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
  });

  function request(): CreateOrderRequest {
    return {
      userId: tenant.userId,
      memberId: tenant.memberId,
      workspaceId: tenant.workspaceId,
      permissions: permissionsForRole(WorkspaceRole.AGENT),
      idempotencyKey: randomUUID(),
      input: {
        customerId: tenant.customerId,
        fulfilmentMethod: 'pickup',
        lines: [{ variantId: tenant.variantId, quantity: 2, discountMinor: 0 }],
        shippingMinor: 0,
      },
    };
  }

  function registration(value: CreateOrderRequest): OperationRecoveryToken {
    return {
      operationId: value.idempotencyKey,
      fingerprint: createHash('sha256')
        .update(
          operationRecoveryFingerprintPreimage(
            'manual_order_create',
            value.idempotencyKey,
            hashOrderRequest(value.workspaceId, value.memberId, normalizeOrderInput(value.input))
          )
        )
        .digest('hex'),
    };
  }

  it('attests a lost manual writer result through the actual staged recovery SDK and PG route', async () => {
    const value = request();
    const token = registration(value);
    const wire = createRecoveryReadHarness(db, value, 'manual_order_create', token);
    const expected = {
      ...token,
      kind: 'manual_order_create',
      workspaceId: value.workspaceId,
      memberId: value.memberId,
    };
    expect(await wire.prepare()).toEqual({ ...expected, status: 'pending' });

    // In-process writer seam only: no registered writer route or dispatch response exists.
    await createRegisteredManualOrder(db, value, token);
    expect(await wire.status()).toEqual({ ...expected, status: 'committed' });
    expect(await wire.fence()).toEqual({ ...expected, status: 'committed' });
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(wire.requests).toEqual(['prepare', 'status', 'fence']);
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
  });

  it('fences through the actual SDK before a delayed manual writer and refuses retired credentials', async () => {
    const value = request();
    const token = registration(value);
    const wire = createRecoveryReadHarness(db, value, 'manual_order_create', token);
    const expected = {
      ...token,
      kind: 'manual_order_create',
      workspaceId: value.workspaceId,
      memberId: value.memberId,
    };
    expect(await wire.prepare()).toEqual({ ...expected, status: 'pending' });
    expect(await wire.fence()).toEqual({ ...expected, status: 'definitive_not_committed' });
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(await wire.status()).toEqual({ ...expected, status: 'definitive_not_committed' });

    let releaseCookie!: (cookie: string) => void;
    let cookieStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      cookieStarted = resolve;
    });
    const heldCookie = new Promise<string>((resolve) => {
      releaseCookie = resolve;
    });
    const retired = createRecoveryReadHarness(db, value, 'manual_order_create', token, {
      getCookie: () => {
        cookieStarted();
        return heldCookie;
      },
    });
    const pending = expect(retired.status()).rejects.toMatchObject({
      name: 'OperationRecoveryOpeningRetiredError',
    });
    await started;
    retired.retire();
    releaseCookie('synthetic_recovery_session=' + value.userId);
    await pending;
    expect(retired.requests).toEqual([]);
    expect(await db.select().from(orders)).toEqual([]);
    expect(await db.select().from(orderItems)).toEqual([]);
    expect(await db.select().from(operationRecoveryReceipts)).toHaveLength(1);
  });

  it('keeps ordinary default-disabled order replay unchanged and creates no recovery receipt', async () => {
    const value = request();
    const first = await createManualOrder(db, value);
    expect(first.replayed).toBe(false);
    expect(await createManualOrder(db, value, { recovery: 'disabled' })).toEqual({
      ...first,
      replayed: true,
    });
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });

  it('commits the exact canonical order row, items and receipt in one transaction; refuses replay', async () => {
    const value = request();
    const token = registration(value);
    expect(await prepareOperation(db, value, 'manual_order_create', token)).toMatchObject({
      status: 'pending',
    });
    const result = await createRegisteredManualOrder(db, value, token);
    expect(result.replayed).toBe(false);
    const [record] = await db.select().from(orders).where(eq(orders.id, result.order.id));
    expect(record).toMatchObject({
      createdByMemberId: value.memberId,
      idempotencyKey: token.operationId,
      requestHash: hashOrderRequest(
        value.workspaceId,
        value.memberId,
        normalizeOrderInput(value.input)
      ),
    });
    expect(
      await db.select().from(orderItems).where(eq(orderItems.orderId, result.order.id))
    ).toHaveLength(1);
    const receipt = await readOperationStatus(db, value, token);
    expect(receipt).toMatchObject({ ...token, status: 'committed', kind: 'manual_order_create' });
    expect(receipt).not.toHaveProperty('orderId');
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it('refuses mismatched key, changed canonical input, or missing registration without writing', async () => {
    const value = request();
    const token = registration(value);
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    await prepareOperation(db, value, 'manual_order_create', token);
    await expect(
      createRegisteredManualOrder(db, { ...value, idempotencyKey: randomUUID() }, token)
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(
      createRegisteredManualOrder(
        db,
        { ...value, input: { ...value.input, notes: 'Changed' } },
        token
      )
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await readOperationStatus(db, value, token)).toMatchObject({ status: 'pending' });
  });

  it('recovery-aware legacy path rejects any registered key, including terminal and case variants', async () => {
    const value = request();
    const token = registration(value);
    const actor = { ...value, permissions: permissionsForRole(WorkspaceRole.ADMIN) };
    await prepareOperation(db, actor, 'manual_order_create', token);
    await expect(
      createManualOrder(db, value, { recovery: 'recovery-aware' })
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    await expect(
      createManualOrder(
        db,
        { ...value, idempotencyKey: value.idempotencyKey.toUpperCase() },
        { recovery: 'recovery-aware' }
      )
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    await fenceOperation(db, actor, token);
    await expect(
      createManualOrder(db, value, { recovery: 'recovery-aware' })
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    // An unrelated recovery kind occupies the same workspace+operation namespace.
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, value.memberId));
    const foreign = request();
    const foreignToken = registration(foreign);
    await prepareOperation(
      db,
      { ...foreign, permissions: permissionsForRole(WorkspaceRole.ADMIN) },
      'product_create',
      foreignToken
    );
    await expect(
      createManualOrder(db, foreign, { recovery: 'recovery-aware' })
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    const untracked = request();
    // A new ordinary key still follows the existing business writer in recovery-aware mode.
    expect((await createManualOrder(db, untracked, { recovery: 'recovery-aware' })).replayed).toBe(
      false
    );
    expect(await db.select().from(orders)).toHaveLength(1);
  });

  it.each([
    'wrong user',
    'wrong member',
    'wrong workspace',
    'removed member',
    'malformed user',
    'malformed member',
    'malformed workspace',
    'missing claimed permission',
  ] as const)(
    'refuses a recovery-aware key without disclosing registration to a %s',
    async (invalidActor) => {
      const value = request();
      const token = registration(value);
      await prepareOperation(db, value, 'manual_order_create', token);
      const unauthorized = { ...value };
      if (invalidActor === 'wrong user') unauthorized.userId = randomUUID();
      if (invalidActor === 'wrong member') unauthorized.memberId = randomUUID();
      if (invalidActor === 'wrong workspace') unauthorized.workspaceId = randomUUID();
      if (invalidActor === 'malformed user') unauthorized.userId = 'not-a-user';
      if (invalidActor === 'malformed member') unauthorized.memberId = 'not-a-member';
      if (invalidActor === 'malformed workspace') unauthorized.workspaceId = 'not-a-workspace';
      if (invalidActor === 'missing claimed permission') unauthorized.permissions = [];
      if (invalidActor === 'removed member')
        await db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, value.memberId));

      // Keep all other request fields unchanged, including the former permission snapshot.
      // The exact registered key, uppercase alias, absent UUID and non-recovery key must all
      // refuse the same actor before the registry/replay could expose whether a row exists.
      for (const idempotencyKey of [
        value.idempotencyKey,
        value.idempotencyKey.toUpperCase(),
        randomUUID(),
        'legacy-key-not-a-recovery-id',
      ]) {
        await expect(
          createManualOrder(db, { ...unauthorized, idempotencyKey }, { recovery: 'recovery-aware' })
        ).rejects.toMatchObject({ kind: 'forbidden' });
      }
      expect(await db.select().from(orders)).toEqual([]);
      expect(await db.select().from(orderItems)).toEqual([]);
      expect((await db.select().from(operationRecoveryReceipts)).map((row) => row.status)).toEqual([
        'pending',
      ]);
    }
  );

  it('the actual aware order writer owns common admission before waiting on its original order lock', async () => {
    const value = request();
    const token = registration(value);
    let writer: Promise<unknown> | undefined;
    let registering: Promise<unknown> | undefined;
    async function waitForBlockedAdvisories(count: number) {
      for (let n = 0; n < 250; n++) {
        const [probe] = await db.execute<{ waiting: number }>(sql`
          select count(*)::integer as waiting from pg_locks
          where locktype = 'advisory' and not granted
          and database = (select oid from pg_database where datname = current_database())
        `);
        if ((probe?.waiting ?? 0) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Expected real blocked advisory requests in this disposable database.');
    }
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          select pg_advisory_xact_lock(hashtextextended(
            ${value.workspaceId.toLowerCase() + ':' + value.idempotencyKey}, 0))
        `);
        writer = createManualOrder(db, value, { recovery: 'recovery-aware' }).then(
          (result) => ({ result }),
          (error: unknown) => ({ error })
        );
        await waitForBlockedAdvisories(1);
        expect(
          await db.transaction((probe) =>
            lockOperationKey(probe, value.workspaceId, value.idempotencyKey, 'try')
          )
        ).toBe(false);
        registering = prepareOperation(db, value, 'manual_order_create', token).then(
          (result) => ({ result }),
          (error: unknown) => ({ error })
        );
        await waitForBlockedAdvisories(2);
        expect(await fenceOperation(db, value, token)).toEqual({ ...token, status: 'unknown' });
        expect(await readOperationStatus(db, value, token)).toEqual({
          ...token,
          status: 'unknown',
        });
      });
    } finally {
      // Release the original lock and always drain both transactions before the next fixture.
      await Promise.allSettled([writer, registering]);
    }
    expect(await writer).toMatchObject({ result: { replayed: false } });
    expect(await registering).toEqual({ result: { ...token, status: 'unknown' } });
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });

  it('rolls back refused business write and receipt remains pending until explicit fence', async () => {
    const value = request();
    value.input = { ...value.input, customerId: randomUUID() };
    const token = registration(value);
    await prepareOperation(db, value, 'manual_order_create', token);
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await readOperationStatus(db, value, token)).toMatchObject({ status: 'pending' });
    expect(await fenceOperation(db, value, token)).toMatchObject({
      status: 'definitive_not_committed',
    });
    await expect(createRegisteredManualOrder(db, value, token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });
});
