import { createHash, randomUUID } from 'node:crypto';

import {
  FULFILMENT_ADDRESS_MESSAGES,
  FULFILMENT_METHODS,
  WorkspaceRole,
  permissionsForRole,
  type CreateManualOrderInput,
  type FulfilmentMethod,
} from '@repo/contracts';
import {
  orderCounters,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  stockMovements,
  type Database,
} from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import { OrderRequestError } from '../../src/modules/orders/errors';
import {
  deliverOrder,
  packOrder,
  processOrder,
  shipOrder,
} from '../../src/modules/orders/fulfilOrder';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import type { CreateOrderRequest } from '../../src/modules/orders/types';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';
import { FULFILMENT_CONTRACT_HEADERS } from '../utils/orderContract';
import { buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { PG_ERROR_CODES, rejectedPg } from '../utils/pgError';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);

const ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550100',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

const ADDRESS_FREE_METHODS = ['pickup', 'counter'] as const;
const ADDRESS_METHODS = ['courier', 'local_delivery'] as const;

describe('conditional fulfilment method and address (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;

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
    other = await orderTenant(db);
  });

  /** A request body for the method: an address exactly when the method needs one. */
  function body(
    method: FulfilmentMethod | undefined,
    overrides: Partial<CreateManualOrderInput> = {}
  ): CreateManualOrderInput {
    const needsAddress =
      method === undefined || method === 'courier' || method === 'local_delivery';
    return {
      customerId: tenant.customerId,
      lines: [{ variantId: tenant.variantId, quantity: 2, discountMinor: 0 }],
      shippingMinor: 0,
      ...(method === undefined ? {} : { fulfilmentMethod: method }),
      ...(needsAddress ? { shippingAddress: ADDRESS } : {}),
      ...overrides,
    };
  }

  /** A create request as the route would build it for the tenant's agent. */
  function request(
    input: CreateManualOrderInput,
    key = 'key-' + randomUUID(),
    overrides: Partial<CreateOrderRequest> = {}
  ): CreateOrderRequest {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: AGENT,
      idempotencyKey: key,
      input,
      ...overrides,
    };
  }

  /** The kind and field messages of a refused request. */
  async function refusal(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof OrderRequestError) {
        return { kind: error.kind, fields: error.fields };
      }
      throw error;
    }
    throw new Error('expected the request to be refused');
  }

  /** Counts stored orders for a workspace. */
  async function orderCount(workspaceId = tenant.workspaceId) {
    return (await db.select().from(orders).where(eq(orders.workspaceId, workspaceId))).length;
  }

  /** The stored order row. */
  async function storedOrder(orderId: string) {
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    return row!;
  }

  /** The tenant variant's stock counters. */
  async function stock() {
    const [variant] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    return variant!;
  }

  /** Every nullable address column of the stored row. */
  function addressColumns(row: typeof orders.$inferSelect) {
    return [
      row.shipRecipientName,
      row.shipPhone,
      row.shipLine1,
      row.shipLine2,
      row.shipCity,
      row.shipState,
      row.shipPostalCode,
      row.shipCountry,
    ];
  }

  describe('creation by method', () => {
    it('keeps a request without a method a courier order with its address', async () => {
      const created = await createManualOrder(db, request(body(undefined)));
      expect(created.order.fulfilmentMethod).toBe('courier');
      expect(created.order.shippingAddress).toEqual(ADDRESS);
      const row = await storedOrder(created.order.id);
      expect(row.fulfilmentMethod).toBe('courier');
      expect(row.shipCity).toBe(ADDRESS.city);
    });

    it.each(ADDRESS_METHODS)('stores the address snapshot of a %s order', async (method) => {
      const created = await createManualOrder(db, request(body(method)));
      expect(created.order.fulfilmentMethod).toBe(method);
      expect(created.order.shippingAddress).toEqual(ADDRESS);
      const row = await storedOrder(created.order.id);
      expect(row.fulfilmentMethod).toBe(method);
      expect(addressColumns(row).filter((value) => value !== null)).toHaveLength(7);
    });

    it.each(ADDRESS_FREE_METHODS)('stores no address for a %s order', async (method) => {
      const created = await createManualOrder(db, request(body(method)));
      expect(created.order).toMatchObject({
        fulfilmentMethod: method,
        shippingAddress: null,
        status: 'new',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
      });
      expect(addressColumns(await storedOrder(created.order.id))).toEqual(Array(8).fill(null));
      expect(created.order.totals.totalMinor).toBe(21_000);
    });

    it('prices a pickup order exactly as a courier order with the same lines', async () => {
      const courier = await createManualOrder(db, request(body('courier')));
      const pickup = await createManualOrder(db, request(body('pickup')));
      expect(pickup.order.totals).toEqual(courier.order.totals);
      expect(pickup.order.items.map(({ lineId: _line, ...rest }) => rest)).toEqual(
        courier.order.items.map(({ lineId: _line, ...rest }) => rest)
      );
    });

    it('reads an address-free order back through the detail and list reads', async () => {
      const created = await createManualOrder(db, request(body('counter')));
      const detail = await getOrder(db, {
        workspaceId: tenant.workspaceId,
        permissions: AGENT,
        orderId: created.order.id,
      });
      expect(detail).toMatchObject({ fulfilmentMethod: 'counter', shippingAddress: null });
      const page = await listOrders(db, {
        workspaceId: tenant.workspaceId,
        permissions: AGENT,
        query: { limit: 10 },
      });
      expect(page.items.map((item) => item.id)).toEqual([created.order.id]);
    });
  });

  describe('server validation', () => {
    it.each(ADDRESS_METHODS)(
      'refuses a %s order without an address and writes nothing',
      async (method) => {
        const { shippingAddress: _omitted, ...withoutAddress } = body(method);
        expect(
          await refusal(createManualOrder(db, request(withoutAddress as CreateManualOrderInput)))
        ).toEqual({
          kind: 'validation_failed',
          fields: { shippingAddress: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED },
        });
        expect(await orderCount()).toBe(0);
        expect(await db.select().from(orderCounters)).toHaveLength(0);
      }
    );

    it.each(ADDRESS_FREE_METHODS)(
      'refuses a %s order that carries an address and writes nothing',
      async (method) => {
        const withAddress = body(method, { shippingAddress: ADDRESS });
        expect(await refusal(createManualOrder(db, request(withAddress)))).toEqual({
          kind: 'validation_failed',
          fields: { shippingAddress: FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED },
        });
        expect(await orderCount()).toBe(0);
        expect(await db.select().from(orderCounters)).toHaveLength(0);
      }
    );

    it('still validates the address of a local delivery in the database', async () => {
      const brokenPin = body('local_delivery', {
        shippingAddress: { ...ADDRESS, postalCode: '12' },
      });
      await expect(createManualOrder(db, request(brokenPin))).rejects.toThrow();
      expect(await orderCount()).toBe(0);
    });
  });

  describe('database integrity', () => {
    /** Inserts a consistent order with the given method and address columns. */
    function insertWith(values: Partial<typeof orders.$inferInsert>) {
      const built = buildOrder(tenant);
      return db.transaction(async (tx) => {
        const rows = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [order] = await tx
          .insert(orders)
          .values({
            ...built.order,
            orderSequence: rows[0]!.allocate_order_sequence,
            ...values,
          })
          .returning();
        await tx.insert(orderItems).values(built.items(order!.id));
        return order!;
      });
    }

    const NO_ADDRESS = {
      shipRecipientName: null,
      shipPhone: null,
      shipLine1: null,
      shipLine2: null,
      shipCity: null,
      shipState: null,
      shipPostalCode: null,
      shipCountry: null,
    };

    it('defaults to courier for an insert that names no method, as every earlier writer does', async () => {
      const row = await insertWith({});
      expect(row.fulfilmentMethod).toBe('courier');
    });

    it('accepts an address-free pickup or counter row and refuses an address on it', async () => {
      for (const method of ADDRESS_FREE_METHODS) {
        expect(
          (await insertWith({ fulfilmentMethod: method, ...NO_ADDRESS })).shipLine1
        ).toBeNull();
        expect(await rejectedPg(insertWith({ fulfilmentMethod: method }))).toEqual({
          code: PG_ERROR_CODES.CHECK_VIOLATION,
          constraint: 'orders_address_by_method',
        });
      }
    });

    it('refuses a courier or local delivery row with a missing or partial address', async () => {
      for (const method of ADDRESS_METHODS) {
        expect(await rejectedPg(insertWith({ fulfilmentMethod: method, ...NO_ADDRESS }))).toEqual({
          code: PG_ERROR_CODES.CHECK_VIOLATION,
          constraint: 'orders_address_by_method',
        });
        expect(await rejectedPg(insertWith({ fulfilmentMethod: method, shipCity: null }))).toEqual({
          code: PG_ERROR_CODES.CHECK_VIOLATION,
          constraint: 'orders_address_by_method',
        });
      }
    });

    it('refuses an unknown method', async () => {
      const unknown = { fulfilmentMethod: 'drone' } as unknown as Partial<
        typeof orders.$inferInsert
      >;
      expect((await rejectedPg(insertWith(unknown))).code).toBe(PG_ERROR_CODES.CHECK_VIOLATION);
    });

    it('freezes the method and the address after creation', async () => {
      const created = await createManualOrder(db, request(body('pickup')));
      const change = (set: Partial<typeof orders.$inferInsert>) =>
        rejectedPg(db.update(orders).set(set).where(eq(orders.id, created.order.id)));
      expect((await change({ fulfilmentMethod: 'courier' })).code).toBe(
        PG_ERROR_CODES.RESTRICT_VIOLATION
      );
      expect((await change({ shipLine1: 'Somewhere else' })).code).toBeDefined();
      expect((await storedOrder(created.order.id)).fulfilmentMethod).toBe('pickup');
      const courier = await createManualOrder(db, request(body('courier')));
      expect(
        (
          await rejectedPg(
            db
              .update(orders)
              .set({ fulfilmentMethod: 'local_delivery' })
              .where(eq(orders.id, courier.order.id))
          )
        ).code
      ).toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
    });
  });

  describe('idempotency', () => {
    it.each(FULFILMENT_METHODS)(
      'replays the first %s order for the same key and body',
      async (method) => {
        const first = await createManualOrder(db, request(body(method), 'replay-key'));
        const replay = await createManualOrder(db, request(body(method), 'replay-key'));
        expect(first.replayed).toBe(false);
        expect(replay.replayed).toBe(true);
        expect(replay.order).toEqual(first.order);
        expect(await orderCount()).toBe(1);
      }
    );

    it('treats an omitted method and an explicit courier as the same request', async () => {
      const first = await createManualOrder(db, request(body(undefined), 'courier-key'));
      const replay = await createManualOrder(db, request(body('courier'), 'courier-key'));
      expect(replay.replayed).toBe(true);
      expect(replay.order.id).toBe(first.order.id);
      expect(await orderCount()).toBe(1);
    });

    it('replays an order stored by the code before methods existed, by its original request hash', async () => {
      // The hash is rebuilt by hand from the original canonical form, not by the code under test.
      const legacyCanonical =
        `{"customerId":"${tenant.customerId}",` +
        `"lines":[{"discountMinor":0,"quantity":2,"variantId":"${tenant.variantId}"}],` +
        `"shippingAddress":{"city":"${ADDRESS.city}","country":"IN","line1":"${ADDRESS.line1}",` +
        `"phone":"${ADDRESS.phone}","postalCode":"${ADDRESS.postalCode}",` +
        `"recipientName":"${ADDRESS.recipientName}","state":"${ADDRESS.state}"},"shippingMinor":0}`;
      const legacyHash = createHash('sha256')
        .update(
          JSON.stringify([
            tenant.workspaceId.toLowerCase(),
            tenant.memberId.toLowerCase(),
            legacyCanonical,
          ])
        )
        .digest('hex');
      const built = buildOrder(tenant);
      const stored = await db.transaction(async (tx) => {
        const rows = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [order] = await tx
          .insert(orders)
          .values({
            ...built.order,
            orderSequence: rows[0]!.allocate_order_sequence,
            idempotencyKey: 'legacy-key',
            requestHash: legacyHash,
            shipRecipientName: ADDRESS.recipientName,
            shipPhone: ADDRESS.phone,
            shipLine1: ADDRESS.line1,
            shipCity: ADDRESS.city,
            shipState: ADDRESS.state,
            shipPostalCode: ADDRESS.postalCode,
            shipCountry: ADDRESS.country,
          })
          .returning();
        await tx.insert(orderItems).values(built.items(order!.id));
        return order!;
      });
      const omitted = await createManualOrder(db, request(body(undefined), 'legacy-key'));
      const explicit = await createManualOrder(db, request(body('courier'), 'legacy-key'));
      expect(omitted).toMatchObject({ replayed: true, order: { id: stored.id } });
      expect(explicit).toMatchObject({ replayed: true, order: { id: stored.id } });
      expect(await orderCount()).toBe(1);
    });

    it.each([
      ['courier', 'local_delivery'],
      ['local_delivery', 'courier'],
    ] as const)(
      'refuses key reuse when only the method changes from %s to %s',
      async (first, second) => {
        await createManualOrder(db, request(body(first), 'method-key'));
        expect(await refusal(createManualOrder(db, request(body(second), 'method-key')))).toEqual({
          kind: 'idempotency_conflict',
          fields: undefined,
        });
        expect(await orderCount()).toBe(1);
      }
    );

    it('refuses key reuse across address-free methods and across address and address-free', async () => {
      await createManualOrder(db, request(body('pickup'), 'free-key'));
      expect(
        (await refusal(createManualOrder(db, request(body('counter'), 'free-key')))).kind
      ).toBe('idempotency_conflict');
      expect(
        (await refusal(createManualOrder(db, request(body('courier'), 'free-key')))).kind
      ).toBe('idempotency_conflict');
      expect(
        (await refusal(createManualOrder(db, request(body(undefined), 'free-key')))).kind
      ).toBe('idempotency_conflict');
      expect(await orderCount()).toBe(1);
    });

    it('refuses key reuse when a courier order key comes back as an address-free order', async () => {
      await createManualOrder(db, request(body('courier'), 'courier-first'));
      expect(
        (await refusal(createManualOrder(db, request(body('pickup'), 'courier-first')))).kind
      ).toBe('idempotency_conflict');
      expect(await orderCount()).toBe(1);
    });

    it('refuses key reuse with a changed address on a delivery order', async () => {
      await createManualOrder(db, request(body('local_delivery'), 'addr-key'));
      const moved = body('local_delivery', { shippingAddress: { ...ADDRESS, city: 'Elsewhere' } });
      expect((await refusal(createManualOrder(db, request(moved, 'addr-key')))).kind).toBe(
        'idempotency_conflict'
      );
    });

    it('creates exactly one address-free order when the same key arrives concurrently', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, () => createManualOrder(db, request(body('pickup'), 'race-key')))
      );
      expect(new Set(results.map((result) => result.order.id)).size).toBe(1);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(await orderCount()).toBe(1);
    });

    it('scopes keys to the workspace for every method', async () => {
      const here = await createManualOrder(db, request(body('counter'), 'shared-key'));
      const there = await createManualOrder(
        db,
        request(
          {
            ...body('counter'),
            customerId: other.customerId,
            lines: [{ variantId: other.variantId, quantity: 2, discountMinor: 0 }],
          },
          'shared-key',
          { workspaceId: other.workspaceId, memberId: other.memberId, userId: other.userId }
        )
      );
      expect(there.replayed).toBe(false);
      expect(there.order.id).not.toBe(here.order.id);
    });
  });

  describe('stock and payment semantics are unchanged by the method', () => {
    /** Runs one order through confirm, process, pack and ship and returns the stock after each step. */
    async function lifecycle(method: FulfilmentMethod) {
      const created = await createManualOrder(db, request(body(method)));
      const target = {
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        permissions: AGENT,
        orderId: created.order.id,
      };
      const afterCreate = await stock();
      await confirmOrder(db, target);
      const afterConfirm = await stock();
      await processOrder(db, target);
      const [packedRow] = await db
        .select({ version: orders.version })
        .from(orders)
        .where(eq(orders.id, created.order.id));
      await packOrder(db, { ...target, expectedVersion: packedRow!.version });
      await shipOrder(db, target);
      const afterShip = await stock();
      await deliverOrder(db, target);
      return { created, afterCreate, afterConfirm, afterShip, target };
    }

    it.each(FULFILMENT_METHODS)(
      'reserves on confirm, deducts on ship and delivers a %s order',
      async (method) => {
        const { created, afterCreate, afterConfirm, afterShip } = await lifecycle(method);
        expect(afterCreate).toEqual({ onHand: 10, reserved: 0 });
        expect(afterConfirm).toEqual({ onHand: 10, reserved: 2 });
        expect(afterShip).toEqual({ onHand: 8, reserved: 0 });
        const final = await storedOrder(created.order.id);
        expect(final).toMatchObject({
          status: 'delivered',
          fulfilmentStatus: 'delivered',
          fulfilmentMethod: method,
        });
        const movements = await db
          .select({ kind: stockMovements.kind })
          .from(stockMovements)
          .where(eq(stockMovements.workspaceId, tenant.workspaceId));
        expect(movements.map((movement) => movement.kind).sort()).toEqual(['deduct', 'reserve']);
      }
    );

    it.each(FULFILMENT_METHODS)(
      'releases the reservation exactly once when a %s order is cancelled',
      async (method) => {
        const created = await createManualOrder(db, request(body(method)));
        const target = {
          workspaceId: tenant.workspaceId,
          memberId: tenant.memberId,
          permissions: AGENT,
          orderId: created.order.id,
        };
        await confirmOrder(db, target);
        expect(await stock()).toEqual({ onHand: 10, reserved: 2 });
        const cancelled = await cancelOrder(db, target);
        const replay = await cancelOrder(db, target);
        expect(cancelled.order.status).toBe('cancelled');
        expect(replay.replayed).toBe(true);
        expect(await stock()).toEqual({ onHand: 10, reserved: 0 });
        const releases = await db
          .select()
          .from(stockMovements)
          .where(
            and(
              eq(stockMovements.workspaceId, tenant.workspaceId),
              eq(stockMovements.kind, 'release')
            )
          );
        expect(releases).toHaveLength(1);
      }
    );

    it.each(ADDRESS_FREE_METHODS)(
      'derives payment status from the ledger on a %s order',
      async (method) => {
        const created = await createManualOrder(db, request(body(method)));
        const ledger = (amountMinor: number, key: string) =>
          recordLedgerEntry(db, {
            userId: tenant.userId,
            workspaceId: tenant.workspaceId,
            memberId: tenant.memberId,
            permissions: AGENT,
            orderId: created.order.id,
            idempotencyKey: key,
            input: { kind: 'payment', amountMinor, method: 'cash' },
          });
        expect((await ledger(5_000, `${method}-advance`)).ledger.paymentStatus).toBe(
          'partially_paid'
        );
        expect((await ledger(16_000, `${method}-balance`)).ledger.paymentStatus).toBe('paid');
        expect((await storedOrder(created.order.id)).paymentStatus).toBe('paid');
        expect(
          await db
            .select()
            .from(orderPaymentEntries)
            .where(eq(orderPaymentEntries.orderId, created.order.id))
        ).toHaveLength(2);
      }
    );
  });

  describe('HTTP route', () => {
    /** Mounts the route over the real service for a member of the tenant with the given role. */
    function appFor(role: WorkspaceRole, createEnabled = true) {
      return new Hono().route(
        '/',
        createOrderRoutes({
          ...UNUSED_FULFILMENT_STEPS,
          getSessionUser: async () => ({ id: tenant.userId, name: 'Seller', role: 'user' }),
          findMembership: async (workspaceId) =>
            workspaceId === tenant.workspaceId ? { memberId: tenant.memberId, role } : null,
          createOrder: (created) => createManualOrder(db, created),
          createEnabled,
          manualCreateEnabled: createEnabled,
          listOrders: (listed) => listOrders(db, listed),
          readOrder: (read) => getOrder(db, read),
          confirmOrder: (confirmed) => confirmOrder(db, confirmed),
          cancelOrder: (cancelled) => cancelOrder(db, cancelled),
        })
      );
    }
    const path = () => `/api/workspaces/${tenant.workspaceId}/orders`;
    /** Posts a body with an idempotency key. */
    function post(
      app: Hono,
      payload: unknown,
      key = 'http-key',
      url = path(),
      contract: Record<string, string> = FULFILMENT_CONTRACT_HEADERS
    ) {
      return app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': key, ...contract },
        body: JSON.stringify(payload),
      });
    }

    it('creates, replays and conflicts on an address-free order without leaking internals', async () => {
      const app = appFor(WorkspaceRole.AGENT);
      const created = await post(app, body('pickup'));
      expect(created.status).toBe(201);
      const json = await created.json();
      expect(json.order).toMatchObject({ fulfilmentMethod: 'pickup', shippingAddress: null });
      expect(JSON.stringify(json)).not.toMatch(
        /workspaceId|requestHash|idempotencyKey|purchasePrice/
      );

      const replay = await post(app, body('pickup'));
      expect(replay.status).toBe(200);
      expect((await replay.json()).order.id).toBe(json.order.id);

      const conflict = await post(app, body('counter'));
      expect(conflict.status).toBe(409);
      expect((await conflict.json()).error.code).toBe('idempotency_conflict');
      expect(await orderCount()).toBe(1);
    });

    it('keeps the request body of a client written before methods existed working', async () => {
      const app = appFor(WorkspaceRole.AGENT);
      // No Accept: the response keeps the exact original shape, with no method field.
      const created = await post(app, body(undefined), 'http-key', path(), {});
      expect(created.status).toBe(201);
      const { order } = await created.json();
      expect(order).toMatchObject({ shippingAddress: ADDRESS });
      expect(order).not.toHaveProperty('fulfilmentMethod');
      // The same request from a client that asks for the new contract sees the method.
      const replay = await post(app, body(undefined));
      expect(replay.status).toBe(200);
      expect((await replay.json()).order).toMatchObject({
        id: order.id,
        fulfilmentMethod: 'courier',
      });
    });

    it('answers 422 with a shippingAddress field for a missing or unwanted address, and writes nothing', async () => {
      const app = appFor(WorkspaceRole.AGENT);
      for (const method of ADDRESS_METHODS) {
        const { shippingAddress: _omitted, ...withoutAddress } = body(method);
        const response = await post(app, withoutAddress, `missing-${method}`);
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields.shippingAddress).toBe(
          FULFILMENT_ADDRESS_MESSAGES.ADDRESS_REQUIRED
        );
      }
      for (const method of ADDRESS_FREE_METHODS) {
        const response = await post(
          app,
          body(method, { shippingAddress: ADDRESS }),
          `unwanted-${method}`
        );
        expect(response.status).toBe(422);
        expect((await response.json()).error.fields.shippingAddress).toBe(
          FULFILMENT_ADDRESS_MESSAGES.ADDRESS_NOT_ALLOWED
        );
      }
      const unknown = await post(app, { ...body('courier'), fulfilmentMethod: 'drone' }, 'unknown');
      expect(unknown.status).toBe(422);
      expect(await orderCount()).toBe(0);
      expect(await db.select().from(orderCounters)).toHaveLength(0);
    });

    it('refuses an unknown workspace member, another workspace and a missing idempotency key', async () => {
      const app = appFor(WorkspaceRole.AGENT);
      const foreign = await post(
        app,
        body('pickup'),
        'cross',
        `/api/workspaces/${other.workspaceId}/orders`
      );
      expect(foreign.status).toBe(404);
      const missingKey = await app.request(path(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body('pickup')),
      });
      expect(missingKey.status).toBe(422);
      expect(await orderCount(other.workspaceId)).toBe(0);
      expect(await orderCount()).toBe(0);
    });

    it('writes nothing while the create gate is off', async () => {
      const response = await post(appFor(WorkspaceRole.OWNER, false), body('counter'), 'gated');
      expect(response.status).toBe(503);
      expect(await orderCount()).toBe(0);
      expect(await db.select().from(orderCounters)).toHaveLength(0);
    });
  });
});
