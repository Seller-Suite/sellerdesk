import { randomUUID } from 'node:crypto';

import { MAX_MINOR_UNITS, WorkspaceRole } from '@repo/contracts';
import {
  productVariants,
  products,
  stockAdjustmentRequests,
  stockMovements,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { createApp } from '../../src/app';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { adjustStock } from '../../src/modules/productManagement/adjustStock';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { ProductRequestError } from '../../src/modules/productManagement/errors';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import type { CatalogWriteActor } from '../../src/modules/productManagement/types';
import { createProductRoutes } from '../../src/modules/products/routes';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import {
  addCatalogMember,
  catalogCounts,
  catalogTenant,
  productBody,
  type CatalogActor,
} from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

const USER_HEADER = 'x-test-user';

/** Awaits a promise that must reject with a ProductRequestError and returns it. */
async function refusal(promise: Promise<unknown>): Promise<ProductRequestError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProductRequestError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the adjustment to be refused');
}

describe('manual stock adjustment (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: CatalogActor;
  let other: CatalogActor;
  let variantId: string;
  let otherVariantId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await catalogTenant(db, WorkspaceRole.ADMIN);
    other = await catalogTenant(db, WorkspaceRole.OWNER);
    variantId = await seedVariant(tenant, 10, 4);
    otherVariantId = await seedVariant(other, 10, 0);
  });

  /** Creates a one-variant product through the catalog service, then sets its stock directly as a fixture. */
  async function seedVariant(actor: CatalogActor, onHand: number, reserved: number) {
    const { product } = await createProduct(
      db,
      {
        actor,
        idempotencyKey: 'seed-' + randomUUID(),
        input: productBody({
          variants: [{ sku: 'ADJ-' + randomUUID().slice(0, 8), salePriceMinor: 10_000 }],
        }),
      },
      catalogWritePolicy
    );
    const id = product.variants[0]!.id;
    await db
      .update(productVariants)
      .set({ onHand, reserved })
      .where(and(eq(productVariants.workspaceId, actor.workspaceId), eq(productVariants.id, id)));
    return id;
  }

  /** Adjusts stock as an actor, with a fresh key and a valid reason unless overridden. */
  function adjust(
    quantity: number,
    options: {
      actor?: CatalogWriteActor;
      variant?: string;
      key?: string;
      reason?: string;
      extra?: Record<string, unknown>;
    } = {}
  ) {
    return adjustStock(
      db,
      {
        actor: options.actor ?? tenant,
        variantId: options.variant ?? variantId,
        idempotencyKey: options.key ?? randomUUID(),
        input: { quantity, reason: options.reason ?? 'Recount after stocktake', ...options.extra },
      },
      catalogWritePolicy
    );
  }

  /** Reads one variant's stock and version straight from the table. */
  async function levelOf(id: string) {
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, id));
    return { onHand: row!.onHand, reserved: row!.reserved, version: row!.version };
  }

  /** The count of adjustment movements and of key records, to prove a refusal wrote nothing. */
  async function ledgerCounts() {
    const movements = await db.select().from(stockMovements);
    const requests = await db.select().from(stockAdjustmentRequests);
    return { movements: movements.length, requests: requests.length };
  }

  describe('success', () => {
    it('adds stock and appends one attributed movement with its key record', async () => {
      const before = await levelOf(variantId);
      const result = await adjust(5, { key: 'key-add', reason: '  Received a supplier carton  ' });

      expect(result.replayed).toBe(false);
      expect(result.adjustment).toMatchObject({
        variantId,
        quantity: 5,
        reason: 'Received a supplier carton',
      });
      expect(result.variant.stock).toEqual({ onHand: 15, reserved: 4, available: 11 });
      expect(result.variant.version).toBe(before.version + 1);
      expect(Object.keys(result).sort()).toEqual(['adjustment', 'replayed', 'variant']);
      expect(Object.keys(result.adjustment).sort()).toEqual([
        'createdAt',
        'id',
        'quantity',
        'reason',
        'variantId',
      ]);
      expect(Object.keys(result.variant).sort()).toEqual([
        'id',
        'label',
        'productId',
        'sku',
        'status',
        'stock',
        'updatedAt',
        'version',
      ]);

      const [movement] = await db
        .select()
        .from(stockMovements)
        .where(eq(stockMovements.variantId, variantId));
      expect(movement).toMatchObject({
        workspaceId: tenant.workspaceId,
        kind: 'adjustment',
        quantity: 5,
        orderItemId: null,
        createdByMemberId: tenant.memberId,
        reason: 'Received a supplier carton',
      });
      const [record] = await db.select().from(stockAdjustmentRequests);
      expect(record).toMatchObject({
        workspaceId: tenant.workspaceId,
        idempotencyKey: 'key-add',
        movementId: movement!.id,
      });
      expect(await levelOf(variantId)).toEqual({
        onHand: 15,
        reserved: 4,
        version: before.version + 1,
      });
    });

    it('removes stock down to exactly what is reserved, and never touches reserved', async () => {
      const result = await adjust(-6);
      expect(result.variant.stock).toEqual({ onHand: 4, reserved: 4, available: 0 });
    });

    it('allows an owner and reaches the stored maximum exactly', async () => {
      const id = await seedVariant(other, MAX_MINOR_UNITS - 1, 0);
      const result = await adjust(1, { actor: other, variant: id });
      expect(result.variant.stock.onHand).toBe(MAX_MINOR_UNITS);
    });
  });

  describe('stock bounds (nothing is saved on a refusal)', () => {
    it.each([
      ['below what is reserved', -7, 10, 4, 'quantity'],
      ['below zero', -4, 3, 0, 'quantity'],
      ['above the stored maximum', 2, MAX_MINOR_UNITS - 1, 0, 'quantity'],
    ])('refuses an adjustment %s', async (_name, quantity, onHand, reserved, field) => {
      const id = await seedVariant(tenant, onHand, reserved);
      const before = await levelOf(id);
      const counts = await ledgerCounts();

      const error = await refusal(adjust(quantity, { variant: id, key: 'bounded-key' }));
      expect(error.kind).toBe('stock_conflict');
      expect(Object.keys(error.fields ?? {})).toEqual([field]);
      expect(await levelOf(id)).toEqual(before);
      expect(await ledgerCounts()).toEqual(counts);

      // The refused key burned nothing: a valid request may reuse it.
      const retry = await adjust(1, { variant: id, key: 'bounded-key' });
      expect(retry.replayed).toBe(false);
    });
  });

  describe('input validation', () => {
    it.each([
      ['zero quantity', { quantity: 0, reason: 'x' }],
      ['fractional quantity', { quantity: 1.5, reason: 'x' }],
      ['quantity above the maximum', { quantity: MAX_MINOR_UNITS + 1, reason: 'x' }],
      ['string quantity', { quantity: '5', reason: 'x' }],
      ['blank reason', { quantity: 1, reason: '   ' }],
      ['missing reason', { quantity: 1 }],
      ['over-long reason', { quantity: 1, reason: 'r'.repeat(201) }],
      ['reason with a control character', { quantity: 1, reason: 'a\u0000b' }],
      ['reason with an email', { quantity: 1, reason: 'for buyer@example.test' }],
      ['reason with a phone number', { quantity: 1, reason: 'call +1 202 555 0100' }],
      ['a customer id', { quantity: 1, reason: 'x', customerId: randomUUID() }],
      ['an order id', { quantity: 1, reason: 'x', orderId: randomUUID() }],
      ['a workspace id', { quantity: 1, reason: 'x', workspaceId: randomUUID() }],
      ['a movement kind', { quantity: 1, reason: 'x', kind: 'deduct' }],
    ])('refuses %s with a field-level error and writes nothing', async (_name, input) => {
      const counts = await ledgerCounts();
      const error = await refusal(
        adjustStock(
          db,
          { actor: tenant, variantId, idempotencyKey: randomUUID(), input },
          catalogWritePolicy
        )
      );
      expect(error.kind).toBe('validation_failed');
      expect(error.fields).toBeDefined();
      expect(await ledgerCounts()).toEqual(counts);
      expect((await levelOf(variantId)).onHand).toBe(10);
    });

    it('refuses a malformed idempotency key', async () => {
      const error = await refusal(adjust(1, { key: 'has space' }));
      expect(error.kind).toBe('validation_failed');
    });

    it('answers a malformed variant id like a missing one', async () => {
      const malformed = await refusal(adjust(1, { variant: 'not-a-uuid' }));
      const missing = await refusal(adjust(1, { variant: randomUUID() }));
      expect(malformed.kind).toBe('not_found');
      expect(malformed.fields).toEqual(missing.fields);
    });
  });

  describe('idempotent replay', () => {
    it('answers an exact retry with the original adjustment and writes nothing', async () => {
      const first = await adjust(3, { key: 'replay-key' });
      const counts = await ledgerCounts();
      const levelAfterFirst = await levelOf(variantId);

      const second = await adjust(3, { key: 'replay-key' });
      expect(second.replayed).toBe(true);
      expect(second.adjustment).toEqual(first.adjustment);
      expect(await levelOf(variantId)).toEqual(levelAfterFirst);
      expect(await ledgerCounts()).toEqual(counts);
    });

    it('applies a retry exactly once under concurrency', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => adjust(2, { key: 'race-same-key' }))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.adjustment.id)).size).toBe(1);
      expect((await levelOf(variantId)).onHand).toBe(12);
      expect(await ledgerCounts()).toEqual({ movements: 1, requests: 1 });
    });

    it('shows the current stock when a replay comes after later adjustments', async () => {
      const first = await adjust(1, { key: 'early-key' });
      await adjust(10, { key: 'later-key' });
      const replay = await adjust(1, { key: 'early-key' });
      expect(replay.adjustment.id).toBe(first.adjustment.id);
      expect(replay.variant.stock.onHand).toBe(21);
    });

    it('treats a new key as an independent adjustment', async () => {
      await adjust(1, { key: 'key-a' });
      const again = await adjust(1, { key: 'key-b' });
      expect(again.replayed).toBe(false);
      expect((await levelOf(variantId)).onHand).toBe(12);
      expect(await ledgerCounts()).toEqual({ movements: 2, requests: 2 });
    });

    it('scopes a key to its workspace', async () => {
      const mine = await adjust(1, { key: 'shared-key' });
      const theirs = await adjust(1, { key: 'shared-key', actor: other, variant: otherVariantId });
      expect(theirs.replayed).toBe(false);
      expect(theirs.adjustment.id).not.toBe(mine.adjustment.id);
    });

    it('refuses the same key for another quantity, reason, variant or member, writing nothing', async () => {
      const secondVariant = await seedVariant(tenant, 5, 0);
      const colleague = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      await adjust(3, { key: 'conflict-key' });
      const counts = await ledgerCounts();

      const attempts = [
        () => adjust(4, { key: 'conflict-key' }),
        () => adjust(3, { key: 'conflict-key', reason: 'A different reason' }),
        () => adjust(3, { key: 'conflict-key', variant: secondVariant }),
        () => adjust(3, { key: 'conflict-key', actor: colleague }),
      ];
      for (const attempt of attempts) {
        expect((await refusal(attempt())).kind).toBe('idempotency_conflict');
      }
      expect(await ledgerCounts()).toEqual(counts);
      expect((await levelOf(variantId)).onHand).toBe(13);
    });
  });

  describe('authorization (re-checked in the transaction)', () => {
    it('refuses roles without products.write', async () => {
      const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
      expect((await refusal(adjust(1, { actor: agent }))).kind).toBe('forbidden');
      expect((await levelOf(variantId)).onHand).toBe(10);
    });

    it('refuses a member demoted after the route resolved them, even for a replayed key', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      await adjust(1, { actor: admin, key: 'before-demotion' });
      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await refusal(adjust(1, { actor: admin, key: 'before-demotion' }))).kind).toBe(
        'forbidden'
      );
      expect((await refusal(adjust(1, { actor: admin }))).kind).toBe('forbidden');
      expect((await levelOf(variantId)).onHand).toBe(11);
    });

    it('refuses a removed member and a mismatched user or workspace', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      expect((await refusal(adjust(1, { actor: { ...admin, userId: other.userId } }))).kind).toBe(
        'forbidden'
      );
      expect(
        (await refusal(adjust(1, { actor: { ...admin, workspaceId: other.workspaceId } }))).kind
      ).toBe('forbidden');
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date(), userId: null })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await refusal(adjust(1, { actor: admin }))).kind).toBe('forbidden');
    });

    it('waits for a concurrent demotion and then refuses', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      const demotion = holdTransaction(db, async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, admin.memberId));
      });
      await demotion.ready;
      const pending = refusal(adjust(1, { actor: admin }));
      await waitForBlockedSessions(db, 1);
      demotion.release();
      await demotion.finished;
      expect((await pending).kind).toBe('forbidden');
      expect((await levelOf(variantId)).onHand).toBe(10);
    });
  });

  describe('tenancy and availability', () => {
    it('answers another workspace variant exactly like a missing one and changes nothing there', async () => {
      const before = await levelOf(otherVariantId);
      const foreign = await refusal(adjust(1, { variant: otherVariantId }));
      const missing = await refusal(adjust(1, { variant: randomUUID() }));
      expect(foreign.kind).toBe('not_found');
      expect({ kind: foreign.kind, fields: foreign.fields, message: foreign.message }).toEqual({
        kind: missing.kind,
        fields: missing.fields,
        message: missing.message,
      });
      expect(await levelOf(otherVariantId)).toEqual(before);
    });

    it('refuses an archived variant and an archived product', async () => {
      await db
        .update(productVariants)
        .set({ status: 'archived' })
        .where(eq(productVariants.id, variantId));
      const archivedVariant = await refusal(adjust(1));
      expect(archivedVariant.kind).toBe('stock_conflict');
      expect(Object.keys(archivedVariant.fields ?? {})).toEqual(['variantId']);

      const sibling = await seedVariant(tenant, 5, 0);
      const [owner] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, sibling));
      await db
        .update(products)
        .set({ status: 'archived' })
        .where(eq(products.id, owner!.productId));
      expect((await refusal(adjust(1, { variant: sibling }))).kind).toBe('stock_conflict');
      expect((await levelOf(sibling)).onHand).toBe(5);
    });

    it('waits for a concurrent product archive (parent lock before the variant) and then refuses', async () => {
      const [owner] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, variantId));
      const archive = holdTransaction(db, async (tx) => {
        await tx
          .update(products)
          .set({ status: 'archived' })
          .where(eq(products.id, owner!.productId));
      });
      await archive.ready;
      const pending = refusal(adjust(1));
      await waitForBlockedSessions(db, 1);
      archive.release();
      await archive.finished;
      expect((await pending).kind).toBe('stock_conflict');
      expect((await levelOf(variantId)).onHand).toBe(10);
    });
  });

  describe('concurrency and the ledger', () => {
    it('lets only one of two racing removals take stock below the reserved bound', async () => {
      const results = await Promise.allSettled([
        adjust(-4, { key: 'race-a' }),
        adjust(-4, { key: 'race-b' }),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected');
      expect((rejected as PromiseRejectedResult).reason).toMatchObject({ kind: 'stock_conflict' });
      expect((await levelOf(variantId)).onHand).toBe(6);
      expect(await ledgerCounts()).toEqual({ movements: 1, requests: 1 });
    });

    it('sums racing adjustments with distinct keys without losing an update', async () => {
      await Promise.all(
        Array.from({ length: 8 }, (_unused, index) => adjust(1, { key: 'sum-' + index }))
      );
      expect((await levelOf(variantId)).onHand).toBe(18);
      expect((await ledgerCounts()).movements).toBe(8);
    });

    it('keeps the movement history append-only', async () => {
      await adjust(1);
      await expect(
        rejectedPgCode(
          db
            .update(stockMovements)
            .set({ quantity: 9 })
            .where(sql`true`)
        )
      ).resolves.toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
      await expect(rejectedPgCode(db.delete(stockMovements).where(sql`true`))).resolves.toBe(
        PG_ERROR_CODES.RESTRICT_VIOLATION
      );
    });

    it('cannot point a key record at another workspace movement', async () => {
      const mine = await adjust(1, { key: 'mine' });
      await expect(
        rejectedPgCode(
          db.insert(stockAdjustmentRequests).values({
            workspaceId: other.workspaceId,
            idempotencyKey: 'cross',
            requestHash: 'a'.repeat(64),
            movementId: mine.adjustment.id,
          })
        )
      ).resolves.toBe(PG_ERROR_CODES.FOREIGN_KEY_VIOLATION);
    });

    it('writes no product, order or audit rows', async () => {
      const before = await catalogCounts(db);
      await adjust(2);
      const after = await catalogCounts(db);
      expect({ ...after, stockMovements: before.stockMovements }).toEqual(before);
      expect(after.stockMovements).toBe(before.stockMovements + 1);
    });
  });
});

describe('stock adjustment over HTTP (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: CatalogActor;
  let other: CatalogActor;
  let variantId: string;
  let otherVariantId: string;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await catalogTenant(db, WorkspaceRole.ADMIN);
    other = await catalogTenant(db, WorkspaceRole.OWNER);
    variantId = await seedVariant(tenant);
    otherVariantId = await seedVariant(other);
  });

  /** Creates a one-variant product with 10 on hand and 4 reserved. */
  async function seedVariant(actor: CatalogActor) {
    const { product } = await createProduct(
      db,
      {
        actor,
        idempotencyKey: 'seed-' + randomUUID(),
        input: productBody({
          variants: [{ sku: 'HTTP-' + randomUUID().slice(0, 8), salePriceMinor: 10_000 }],
        }),
      },
      catalogWritePolicy
    );
    const id = product.variants[0]!.id;
    await db
      .update(productVariants)
      .set({ onHand: 10, reserved: 4 })
      .where(eq(productVariants.id, id));
    return id;
  }

  /** Reads the caller's live membership the way the workspace router does: active rows only. */
  async function findLiveMembership(workspaceId: string, userId: string) {
    const [row] = await db
      .select({ memberId: workspaceMembers.id, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.userId, userId),
          sql`${workspaceMembers.removedAt} is null`
        )
      );
    return row ? { memberId: row.memberId, role: row.role as WorkspaceRole } : null;
  }

  /** Builds the composed app with each write gate set independently; both default to off in production. */
  function buildApp(gates: { catalog: boolean; orders?: boolean }) {
    const dependencies = {
      getSessionUser: async (headers: Headers) => {
        const id = headers.get(USER_HEADER);
        return id ? { id, name: 'Synthetic Seller', role: 'user' } : null;
      },
      findMembership: findLiveMembership,
    };
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderRoutes: createOrderRoutes({
        ...dependencies,
        createOrder: async () => {
          throw new Error('orders are never created here');
        },
        confirmOrder: async () => {
          throw new Error('orders are never confirmed here');
        },
        cancelOrder: async () => {
          throw new Error('orders are never cancelled here');
        },
        ...UNUSED_FULFILMENT_STEPS,
        createEnabled: gates.orders ?? false,
        manualCreateEnabled: gates.orders ?? false,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
      }),
      productRoutes: createProductRoutes({
        db,
        ...dependencies,
        createProduct: (request) => createProduct(db, request, catalogWritePolicy),
        adjustStock: (request) => adjustStock(db, request, catalogWritePolicy),
        createEnabled: gates.catalog,
        stockAdjustEnabled: gates.catalog,
      }),
    });
  }

  type App = ReturnType<typeof buildApp>;

  /** Posts an adjustment body for a variant as the given user, with a key unless it is null. */
  function post(
    app: App,
    actor: CatalogActor,
    variant: string,
    body: unknown,
    key: string | null = randomUUID()
  ) {
    return app.request(
      `/api/workspaces/${actor.workspaceId}/products/variants/${variant}/stock-adjustments`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [USER_HEADER]: actor.userId,
          ...(key === null ? {} : { 'Idempotency-Key': key }),
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }
    );
  }

  /** Reads a variant's stock straight from the table. */
  async function onHandOf(id: string) {
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, id));
    return row!.onHand;
  }

  const BODY = { quantity: 5, reason: 'Recount after stocktake' };

  it('is off by default: an owner or admin gets 503, others 403, and nothing is written', async () => {
    const app = buildApp({ catalog: false });
    const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);

    const disabled = await post(app, tenant, variantId, BODY, null);
    expect(disabled.status).toBe(503);
    expect((await disabled.json()).error.code).toBe('service_unavailable');
    expect((await post(app, tenant, variantId, 'not json')).status).toBe(503);
    expect((await post(app, agent, variantId, BODY)).status).toBe(403);
    expect(await onHandOf(variantId)).toBe(10);
    expect(await db.select().from(stockMovements)).toHaveLength(0);
  });

  it('keeps the catalog gate independent of the order gate', async () => {
    const ordersOnly = buildApp({ catalog: false, orders: true });
    expect((await post(ordersOnly, tenant, variantId, BODY)).status).toBe(503);
    const catalogOnly = buildApp({ catalog: true, orders: false });
    expect((await post(catalogOnly, tenant, variantId, BODY)).status).toBe(201);
  });

  it('checks session, membership, permission, gate, key and body in that order', async () => {
    const app = buildApp({ catalog: true });
    const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
    const path = `/api/workspaces/${tenant.workspaceId}/products/variants/${variantId}/stock-adjustments`;

    expect((await app.request(path, { method: 'POST' })).status).toBe(401);
    expect((await post(app, other, variantId, BODY)).status).toBe(404);
    const outsider = await app.request(path, {
      method: 'POST',
      headers: { [USER_HEADER]: other.userId, 'content-type': 'application/json' },
      body: JSON.stringify(BODY),
    });
    expect(outsider.status).toBe(404);
    expect((await post(app, agent, variantId, BODY)).status).toBe(403);
    const missingKey = await post(app, tenant, variantId, BODY, null);
    expect(missingKey.status).toBe(422);
    expect((await missingKey.json()).error.fields).toHaveProperty('Idempotency-Key');
    expect((await post(app, tenant, variantId, 'not json')).status).toBe(400);
    expect((await post(app, tenant, variantId, { quantity: 0, reason: 'x' })).status).toBe(422);
    expect(
      (await post(app, tenant, variantId, { ...BODY, workspaceId: other.workspaceId })).status
    ).toBe(422);
  });

  it('answers 201 then 200 for a replay with an allowlisted body, and 409 for conflicts', async () => {
    const app = buildApp({ catalog: true });
    const key = 'http-key-1';

    const created = await post(app, tenant, variantId, BODY, key);
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.adjustment).toMatchObject({ variantId, quantity: 5 });
    expect(createdBody.variant.stock).toEqual({ onHand: 15, reserved: 4, available: 11 });
    expect(JSON.stringify(createdBody)).not.toContain(tenant.workspaceId);
    expect(JSON.stringify(createdBody)).not.toContain(tenant.memberId);

    const replay = await post(app, tenant, variantId, BODY, key);
    expect(replay.status).toBe(200);
    expect((await replay.json()).adjustment).toEqual(createdBody.adjustment);
    expect(await onHandOf(variantId)).toBe(15);

    const conflict = await post(app, tenant, variantId, { ...BODY, quantity: 6 }, key);
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe('idempotency_conflict');

    const tooLow = await post(app, tenant, variantId, { quantity: -12, reason: 'Write-off' });
    expect(tooLow.status).toBe(409);
    const tooLowBody = await tooLow.json();
    expect(tooLowBody.error.code).toBe('stock_conflict');
    expect(Object.keys(tooLowBody.error.fields)).toEqual(['quantity']);
    expect(await onHandOf(variantId)).toBe(15);
  });

  it('answers another workspace variant and a random one with the same 404', async () => {
    const app = buildApp({ catalog: true });
    const foreign = await post(app, tenant, otherVariantId, BODY);
    const missing = await post(app, tenant, randomUUID(), BODY);
    const malformed = await post(app, tenant, 'not-a-uuid', BODY);
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
    expect(await onHandOf(otherVariantId)).toBe(10);
  });
});
