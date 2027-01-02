import {
  MAX_MINOR_UNITS,
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  stockAdjustmentRequests,
  stockMovements,
  productVariants,
  workspaceMembers,
  workspaces,
} from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  adjustRegisteredStock,
  adjustStock,
} from '../../../src/modules/productManagement/adjustStock';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import {
  catalogWritePolicy,
  denyCatalogWrites,
} from '../../../src/modules/productManagement/policy';
import { hashStockAdjustmentRequest } from '../../../src/modules/productManagement/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const ACTOR = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
};
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const PRODUCT_ID = '55555555-5555-4555-8555-555555555555';
const MOVEMENT_ID = '66666666-6666-4666-8666-666666666666';
const KEY = 'adjust-key-1';
const NOW = new Date('2026-01-02T03:04:05.678Z');
const INPUT = { quantity: 5, reason: 'Recount after stocktake' };
const MEMBER = [{ role: WorkspaceRole.ADMIN, currency: 'INR' }];

/** A stored variant row with the given stock. */
function variantRow(onHand: number, reserved: number, status = 'active') {
  return {
    id: VARIANT_ID,
    workspaceId: ACTOR.workspaceId,
    productId: PRODUCT_ID,
    sku: 'SKU-1',
    label: null,
    salePriceMinor: 1000,
    purchasePriceMinor: 400,
    taxBasisPoints: 0,
    status,
    onHand,
    reserved,
    version: 2,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** A stored adjustment movement. */
function movementRow(quantity = 5) {
  return {
    id: MOVEMENT_ID,
    workspaceId: ACTOR.workspaceId,
    variantId: VARIANT_ID,
    orderItemId: null,
    kind: 'adjustment',
    quantity,
    inspected: false,
    reason: INPUT.reason,
    createdByMemberId: ACTOR.memberId,
    createdAt: NOW,
  };
}

/** The results the fake database queues for a request that reaches the stock write. */
function writePath(level: ReturnType<typeof variantRow>, product = [{ status: 'active' }]) {
  return [MEMBER, undefined, [], [{ productId: PRODUCT_ID }], product, [level]];
}

/** Runs an adjustment that must be refused and returns the refusal. */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProductRequestError);
    return error as ProductRequestError;
  }
  throw new Error('expected the adjustment to be refused');
}

/** Builds the request the service receives, with overrides. */
function request(overrides: Record<string, unknown> = {}) {
  return { actor: ACTOR, variantId: VARIANT_ID, idempotencyKey: KEY, input: INPUT, ...overrides };
}

describe('adjustStock (database-free)', () => {
  it('writes the variant, one adjustment movement and the key record, in lock order', async () => {
    const { db, calls } = createFakeDatabase([
      ...writePath(variantRow(10, 4)),
      [variantRow(15, 4)],
      [movementRow()],
      undefined,
    ]);
    const result = await adjustStock(db, request(), catalogWritePolicy);

    expect(result.replayed).toBe(false);
    expect(result.variant.stock).toEqual({ onHand: 15, reserved: 4, available: 11 });
    expect(result.adjustment).toEqual({
      id: MOVEMENT_ID,
      variantId: VARIANT_ID,
      quantity: 5,
      reason: INPUT.reason,
      createdAt: NOW.toISOString(),
    });
    const forCalls = calls.filter((call) => call.method === 'for').map((call) => call.args[0]);
    expect(forCalls).toEqual(['share', 'share', 'update']);
    const inserts = argsOf(calls, 'insert').map(([table]) => table);
    expect(inserts).toEqual([stockMovements, stockAdjustmentRequests]);
    expect(argsOf(calls, 'update').map(([table]) => table)).toEqual([productVariants]);
    const [movementValues, recordValues] = argsOf(calls, 'values').map(([values]) => values) as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(movementValues).toMatchObject({
      workspaceId: ACTOR.workspaceId,
      variantId: VARIANT_ID,
      kind: 'adjustment',
      quantity: 5,
      reason: INPUT.reason,
      createdByMemberId: ACTOR.memberId,
    });
    expect(recordValues).toMatchObject({
      workspaceId: ACTOR.workspaceId,
      idempotencyKey: KEY,
      movementId: MOVEMENT_ID,
      requestHash: hashStockAdjustmentRequest(ACTOR.workspaceId, ACTOR.memberId, VARIANT_ID, INPUT),
    });
  });

  it('replays a recorded key without locking or writing anything', async () => {
    const hash = hashStockAdjustmentRequest(ACTOR.workspaceId, ACTOR.memberId, VARIANT_ID, INPUT);
    const { db, calls } = createFakeDatabase([
      MEMBER,
      undefined,
      [{ requestHash: hash, movementId: MOVEMENT_ID }],
      [movementRow()],
      [variantRow(15, 4)],
    ]);
    const result = await adjustStock(db, request(), catalogWritePolicy);
    expect(result.replayed).toBe(true);
    expect(result.adjustment.id).toBe(MOVEMENT_ID);
    expect(result.variant.stock.onHand).toBe(15);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'update')).toHaveLength(0);
    expect(calls.filter((call) => call.method === 'for').map((call) => call.args[0])).toEqual([
      'share',
    ]);
  });

  it('refuses a recorded key whose request hash differs', async () => {
    const { db } = createFakeDatabase([
      MEMBER,
      undefined,
      [{ requestHash: 'f'.repeat(64), movementId: MOVEMENT_ID }],
    ]);
    expect((await refusal(adjustStock(db, request(), catalogWritePolicy))).kind).toBe(
      'idempotency_conflict'
    );
  });

  it.each([
    ['below what is reserved', variantRow(10, 4), -7, 'quantity'],
    ['below zero', variantRow(3, 0), -4, 'quantity'],
    ['above the maximum', variantRow(MAX_MINOR_UNITS - 1, 0), 2, 'quantity'],
  ])('refuses stock %s without writing', async (_name, level, quantity, field) => {
    const { db, calls } = createFakeDatabase(writePath(level));
    const error = await refusal(
      adjustStock(db, request({ input: { ...INPUT, quantity } }), catalogWritePolicy)
    );
    expect(error.kind).toBe('stock_conflict');
    expect(Object.keys(error.fields ?? {})).toEqual([field]);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'update')).toHaveLength(0);
  });

  it('allows removal down to exactly the reserved quantity', async () => {
    const { db } = createFakeDatabase([
      ...writePath(variantRow(10, 4)),
      [variantRow(4, 4)],
      [movementRow(-6)],
      undefined,
    ]);
    const result = await adjustStock(
      db,
      request({ input: { ...INPUT, quantity: -6 } }),
      catalogWritePolicy
    );
    expect(result.variant.stock).toEqual({ onHand: 4, reserved: 4, available: 0 });
  });

  it('refuses a missing variant, an archived variant and an archived product', async () => {
    const missing = createFakeDatabase([MEMBER, undefined, [], []]);
    expect((await refusal(adjustStock(missing.db, request(), catalogWritePolicy))).kind).toBe(
      'not_found'
    );
    const archivedVariant = createFakeDatabase(writePath(variantRow(10, 0, 'archived')));
    const variantError = await refusal(
      adjustStock(archivedVariant.db, request(), catalogWritePolicy)
    );
    expect(variantError.kind).toBe('stock_conflict');
    expect(Object.keys(variantError.fields ?? {})).toEqual(['variantId']);
    const archivedProduct = createFakeDatabase(
      writePath(variantRow(10, 0), [{ status: 'archived' }])
    );
    expect(
      (await refusal(adjustStock(archivedProduct.db, request(), catalogWritePolicy))).kind
    ).toBe('stock_conflict');
  });

  it('treats a variant that vanished between the lookup and the locks as not found', async () => {
    const { db } = createFakeDatabase([MEMBER, undefined, [], [{ productId: PRODUCT_ID }], [], []]);
    expect((await refusal(adjustStock(db, request(), catalogWritePolicy))).kind).toBe('not_found');
  });

  it('refuses a malformed variant id, key or body, and a malformed actor, before any lock', async () => {
    const malformedVariant = createFakeDatabase([MEMBER]);
    expect(
      (
        await refusal(
          adjustStock(malformedVariant.db, request({ variantId: 'nope' }), catalogWritePolicy)
        )
      ).kind
    ).toBe('not_found');
    const badKey = createFakeDatabase([MEMBER]);
    expect(
      (
        await refusal(
          adjustStock(badKey.db, request({ idempotencyKey: 'a b' }), catalogWritePolicy)
        )
      ).kind
    ).toBe('validation_failed');
    const badBody = createFakeDatabase([MEMBER]);
    const bodyError = await refusal(
      adjustStock(badBody.db, request({ input: { quantity: 0, reason: ' ' } }), catalogWritePolicy)
    );
    expect(bodyError.kind).toBe('validation_failed');
    expect(Object.keys(bodyError.fields ?? {}).sort()).toEqual(['quantity', 'reason']);
    const badActor = createFakeDatabase([]);
    expect(
      (
        await refusal(
          adjustStock(
            badActor.db,
            request({ actor: { ...ACTOR, memberId: 'nope' } }),
            catalogWritePolicy
          )
        )
      ).kind
    ).toBe('forbidden');
    expect(argsOf(badActor.calls, 'select')).toHaveLength(0);
  });

  it('refuses a missing member and a role the policy denies', async () => {
    const missing = createFakeDatabase([[]]);
    expect((await refusal(adjustStock(missing.db, request(), catalogWritePolicy))).kind).toBe(
      'forbidden'
    );
    const denied = createFakeDatabase([MEMBER]);
    expect((await refusal(adjustStock(denied.db, request(), denyCatalogWrites))).kind).toBe(
      'forbidden'
    );
    const agent = createFakeDatabase([[{ role: WorkspaceRole.AGENT, currency: 'INR' }]]);
    expect((await refusal(adjustStock(agent.db, request(), catalogWritePolicy))).kind).toBe(
      'forbidden'
    );
  });

  const operationId = '77777777-aaaa-4bbb-8ccc-777777777777';
  const aware = { legacyKeyMode: 'recovery-aware' } as const;
  const isolation = [{ isolation: 'read committed' }];

  it('keeps an ordinary non-recovery key on the existing stock path in aware mode', async () => {
    const { db, calls } = createFakeDatabase([
      ...writePath(variantRow(10, 4)),
      [variantRow(15, 4)],
      [movementRow()],
      undefined,
    ]);
    expect(await adjustStock(db, request(), catalogWritePolicy, aware)).toMatchObject({
      replayed: false,
      variant: { stock: { onHand: 15, reserved: 4, available: 11 } },
    });
    expect(argsOf(calls, 'execute')).toHaveLength(1);
    expect(argsOf(calls, 'from').map(([table]) => table)).not.toContain(operationRecoveryReceipts);
    expect(argsOf(calls, 'insert').map(([table]) => table)).toEqual([
      stockMovements,
      stockAdjustmentRequests,
    ]);
  });

  it('checks the canonical aware key actor shape before acquiring any lock or reading the registry', async () => {
    const { db, calls } = createFakeDatabase([]);
    await expect(
      adjustStock(
        db,
        request({ idempotencyKey: operationId, actor: { ...ACTOR, userId: 'invalid' } }),
        catalogWritePolicy,
        aware
      )
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(calls).toEqual([]);
  });

  it('takes common authority first, then refuses an inactive workspace without touching membership or the registry', async () => {
    const { db, calls } = createFakeDatabase([isolation, [{ status: WorkspaceStatus.DELETING }]]);
    await expect(
      adjustStock(db, request({ idempotencyKey: operationId }), catalogWritePolicy, aware)
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(calls[0]?.method).toBe('execute');
    expect(argsOf(calls, 'from').map(([table]) => table)).toEqual([workspaces]);
    expect(argsOf(calls, 'for')).toEqual([['share']]);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('refuses an otherwise valid aware actor when its current member is missing, before registry lookup', async () => {
    const { db, calls } = createFakeDatabase([isolation, [{ status: WorkspaceStatus.ACTIVE }], []]);
    await expect(
      adjustStock(db, request({ idempotencyKey: operationId }), catalogWritePolicy, aware)
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(argsOf(calls, 'execute')).toHaveLength(1);
    expect(argsOf(calls, 'from').map(([table]) => table)).toEqual([workspaces, workspaceMembers]);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('maps a registered uppercase alias to existing conflict only after actual workspace and actor checks', async () => {
    const { db, calls } = createFakeDatabase([
      isolation,
      [{ status: WorkspaceStatus.ACTIVE }],
      MEMBER,
      isolation,
      [{ operationId }],
    ]);
    await expect(
      adjustStock(
        db,
        request({ idempotencyKey: operationId.toUpperCase() }),
        catalogWritePolicy,
        aware
      )
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    expect(argsOf(calls, 'from').map(([table]) => table)).toEqual([
      workspaces,
      workspaceMembers,
      operationRecoveryReceipts,
    ]);
    const locks = argsOf(calls, 'execute').map(([query]) =>
      new PgDialect().sqlToQuery(query as SQL)
    );
    expect(locks).toHaveLength(2);
    expect(locks[0]).toEqual(locks[1]);
    expect(locks[0]?.sql).toContain('pg_advisory_xact_lock');
    expect(locks[0]?.params).toHaveLength(2);
    expect(argsOf(calls, 'update')).toHaveLength(0);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('refuses unsupported aware isolation without a registry lookup and propagates unrelated failures', async () => {
    const unsupported = createFakeDatabase([[{ isolation: 'serializable' }]]);
    await expect(
      adjustStock(
        unsupported.db,
        request({ idempotencyKey: operationId }),
        catalogWritePolicy,
        aware
      )
    ).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    expect(argsOf(unsupported.calls, 'from')).toHaveLength(0);
    const boom = new Error('TEST-ONLY database failure');
    const failure = createFakeDatabase([boom]);
    await expect(
      adjustStock(failure.db, request({ idempotencyKey: operationId }), catalogWritePolicy, aware)
    ).rejects.toBe(boom);
    expect(argsOf(failure.calls, 'from')).toHaveLength(0);
  });

  it('rejects an unrecognized writer admission mode without acquiring any lock', async () => {
    const { db, calls } = createFakeDatabase([]);
    await expect(
      adjustStock(db, request(), catalogWritePolicy, { legacyKeyMode: 'invalid' as never })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(calls).toEqual([]);
  });

  it('refuses invalid registered stock actor, token, body and variant before database access', async () => {
    const actor = { ...ACTOR, permissions: permissionsForRole(WorkspaceRole.ADMIN) };
    const token = { operationId, fingerprint: 'a'.repeat(64) };
    const { db, calls } = createFakeDatabase([]);
    const registered = { actor, variantId: VARIANT_ID, input: INPUT, token };
    await expect(
      adjustRegisteredStock(db, { ...registered, actor: { ...actor, memberId: 'invalid' } })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      adjustRegisteredStock(db, { ...registered, token: { ...token, fingerprint: 'invalid' } })
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(
      adjustRegisteredStock(db, { ...registered, input: { ...INPUT, quantity: 0 } })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    await expect(
      adjustRegisteredStock(db, { ...registered, variantId: 'invalid' })
    ).rejects.toMatchObject({ kind: 'not_found' });
    expect(calls).toEqual([]);
  });

  it('lets a database failure propagate so the transaction rolls back', async () => {
    const boom = new Error('connection lost');
    const { db } = createFakeDatabase([...writePath(variantRow(10, 0)), boom]);
    await expect(adjustStock(db, request(), catalogWritePolicy)).rejects.toBe(boom);
  });
});
