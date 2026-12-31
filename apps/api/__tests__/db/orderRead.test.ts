import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole } from '@repo/contracts';
import {
  customers,
  orderItems,
  orderPaymentEntries,
  orders,
  productVariants,
  products,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';

import { receive } from '../../src/modules/inbox/messages';
import { getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { createOrderRoutes } from '../../src/modules/orders/routes';
import { encodeOrderCursor } from '../../src/modules/orders/utils';
import { orderSearchPredicate } from '../../src/modules/orders/orderSearch';
import {
  addPaymentEntry,
  buildOrder,
  createOrder,
  fakeRequestHash,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../utils/fulfilmentRouteStubs';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const INTERNAL_NOTE = 'internal-note-for-staff-only';
const LEDGER_REFERENCE = 'UTR-SECRET-REFERENCE-123';
const COST_PRICE = 777;
/** Explicit synthetic recipient for the detail test: TEST-ONLY text and a reserved fictional phone number. */
const TEST_SHIPPING_ADDRESS = {
  recipientName: 'TEST-ONLY Recipient',
  phone: '+12025550101',
  line1: 'TEST-ONLY Address Line',
  city: 'TEST-ONLY City',
  state: 'TEST-ONLY State',
  postalCode: '999999',
  country: 'IN',
};

type OrderRow = typeof orders.$inferSelect;
type OrderOverrides = Partial<typeof orders.$inferInsert>;

describe('order read API (real Postgres)', () => {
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

  /** Mounts the real routes and readers for a member of the given tenant, or for nobody. */
  function appFor(
    member: OrderTenant | null = tenant,
    role = WorkspaceRole.AGENT,
    userId = tenant.userId,
    signedIn = true
  ) {
    return new Hono().route(
      '/',
      createOrderRoutes({
        ...UNUSED_FULFILMENT_STEPS,
        getSessionUser: async () =>
          signedIn
            ? {
                id: userId,
                name: 'Seller',
                role: 'user',
              }
            : null,
        findMembership: async (workspaceId) =>
          member && workspaceId === member.workspaceId ? { memberId: member.memberId, role } : null,
        createOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
        // Reads must work with the write gate at its default: off.
        createEnabled: false,
        manualCreateEnabled: false,
        listOrders: (request) => listOrders(db, request),
        readOrder: (request) => getOrder(db, request),
        confirmOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
        cancelOrder: async () => {
          throw new Error('Not used by the read tests.');
        },
      })
    );
  }
  const base = (workspaceId = tenant.workspaceId) => `/api/workspaces/${workspaceId}/orders`;

  /** Reads a list and returns the status with the parsed body and the raw text. */
  async function list(query = '', app = appFor(), workspaceId = tenant.workspaceId) {
    const response = await app.request(`${base(workspaceId)}${query}`);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) };
  }

  /** Reads one order and returns the status with the parsed body and the raw text. */
  async function detail(orderId: string, app = appFor(), workspaceId = tenant.workspaceId) {
    const response = await app.request(`${base(workspaceId)}/${orderId}`);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) };
  }

  /** Inserts orders with lines inside one transaction, so they share one created_at. */
  async function seedOrders(
    target: OrderTenant,
    count: number,
    overrides: (index: number) => OrderOverrides = () => ({})
  ) {
    return db.transaction(async (tx) => {
      const created: OrderRow[] = [];
      for (let index = 0; index < count; index += 1) {
        const built = buildOrder(target);
        const rows = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${target.workspaceId}::uuid)`
        );
        const [order] = await tx
          .insert(orders)
          .values({
            ...built.order,
            ...overrides(index),
            orderSequence: rows[0]!.allocate_order_sequence,
          })
          .returning();
        await tx.insert(orderItems).values(built.items(order!.id));
        created.push(order!);
      }
      return created;
    });
  }

  /** The ids of a list body, in order. */
  const ids = (body: { items: { id: string }[] }) => body.items.map((item) => item.id);

  /** Posts the private search payload to the actual routes with real database readers. */
  async function search(
    body: unknown,
    app = appFor(),
    workspaceId = tenant.workspaceId,
    query = ''
  ) {
    const response = await app.request(`${base(workspaceId)}/search${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: JSON.parse(text), text };
  }

  describe('private wildcard search', () => {
    it('matches order number, active customer name/phone, and historical line title/SKU without duplicated orders', async () => {
      await db
        .update(customers)
        .set({ displayName: 'Unique TestCustomer', phoneE164: '+12025550169' })
        .where(eq(customers.id, tenant.customerId));
      const [first, second] = await seedOrders(tenant, 2);
      await seedOrders(other, 2);
      await db
        .update(products)
        .set({ name: 'New catalog title' })
        .where(eq(products.id, tenant.productId));
      await db
        .update(productVariants)
        .set({ sku: 'NEW-SKU' })
        .where(eq(productVariants.id, tenant.variantId));
      const all = [second!.id, first!.id];
      for (const query of [
        'ord-000',
        'testcustomer',
        '+1 (202) 555-0169',
        '555-0169',
        'cotton',
        'KUR-M-BL',
      ]) {
        const found = await search({ search: query });
        expect(found.status).toBe(200);
        expect(found.headers.get('Cache-Control')).toBe('private, no-store');
        expect(ids(found.body)).toEqual(all);
        expect(found.text).not.toContain('Unique TestCustomer');
        expect(found.text).not.toContain('+12025550169');
      }
      expect(ids((await search({ search: 'ORD-000001' })).body)).toEqual([first!.id]);
      expect(ids((await search({ search: 'NEW-SKU' })).body)).toEqual([]);
    });

    it('filters before pagination, de-duplicates, and scopes cursors to user, workspace, permissions and query', async () => {
      await db
        .update(customers)
        .set({ displayName: 'Cotton customer' })
        .where(eq(customers.id, tenant.customerId));
      const [first, second, third] = await seedOrders(tenant, 3);
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, third!.id));
      const page = await search({ search: 'cotton', status: 'new', limit: 1 });
      expect(ids(page.body)).toEqual([second!.id]);
      const cursor = page.body.nextCursor;
      expect(Buffer.from(cursor, 'base64url').toString()).not.toContain('cotton');
      const next = await search({ search: 'cotton', status: 'new', limit: 1, cursor });
      expect(ids(next.body)).toEqual([first!.id]);
      expect(next.body.nextCursor).toBeNull();
      for (const body of [
        { search: 'KUR', status: 'new', limit: 1, cursor },
        { search: 'cotton', status: 'confirmed', limit: 1, cursor },
        { search: 'cotton', status: 'new', limit: 1, cursor: encodeOrderCursor(2) },
      ])
        expect((await search(body)).status).toBe(422);
      expect(
        (
          await search(
            { search: 'cotton', status: 'new', limit: 1, cursor },
            appFor(tenant, WorkspaceRole.AGENT, randomUUID())
          )
        ).status
      ).toBe(404);
      expect(
        (
          await search(
            { search: 'cotton', status: 'new', limit: 1, cursor },
            appFor(other, WorkspaceRole.AGENT, other.userId),
            other.workspaceId
          )
        ).status
      ).toBe(422);
      // The member's current stored role decides, so a promotion after the cursor was issued ends that cursor.
      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.OWNER })
        .where(eq(workspaceMembers.id, tenant.memberId));
      expect(
        (
          await search(
            { search: 'cotton', status: 'new', limit: 1, cursor },
            appFor(tenant, WorkspaceRole.OWNER)
          )
        ).status
      ).toBe(422);
      expect((await list(`?cursor=${cursor}`)).status).toBe(422);
    });

    it('never matches erased or foreign customer identity, nor shipping snapshot identity', async () => {
      await db
        .update(customers)
        .set({ displayName: 'Unique ErasedName', phoneE164: '+12025550177' })
        .where(eq(customers.id, tenant.customerId));
      const [order] = await seedOrders(tenant, 1, () => ({
        shipRecipientName: 'Unique HiddenSnapshot',
        shipPhone: '+12025550188',
      }));
      await db
        .update(customers)
        .set({ displayName: 'ForeignUnique', phoneE164: '+12025550199' })
        .where(eq(customers.id, other.customerId));
      await seedOrders(other, 1);
      expect(ids((await search({ search: 'ErasedName' })).body)).toEqual([order!.id]);
      const deniedCustomer = await listOrders(db, {
        workspaceId: tenant.workspaceId,
        permissions: ['orders.read'],
        query: { limit: 25 },
        search: { text: 'ErasedName', memberId: tenant.memberId, userId: tenant.memberId },
      });
      expect(deniedCustomer.items).toEqual([]);
      await db
        .update(customers)
        .set({ erasedAt: new Date() })
        .where(eq(customers.id, tenant.customerId));
      for (const term of [
        'ErasedName',
        '555-0177',
        'ForeignUnique',
        '555-0199',
        'HiddenSnapshot',
        '555-0188',
      ]) {
        expect(ids((await search({ search: term })).body)).toEqual([]);
      }
      expect(ids((await search({ search: 'cotton' })).body)).toEqual([order!.id]);
    });

    it('treats pattern metacharacters and injection text literally, rejects malformed inputs, and enforces auth scope', async () => {
      const built = buildOrder(tenant);
      const id = await db.transaction(async (tx) => {
        const seq = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [row] = await tx
          .insert(orders)
          .values({ ...built.order, orderSequence: seq[0]!.allocate_order_sequence })
          .returning();
        await tx
          .insert(orderItems)
          .values(
            built.items(row!.id).map((item) => ({ ...item, productName: 'ABC%_\\! literal title' }))
          );
        return row!.id;
      });
      await seedOrders(tenant, 1);
      expect(ids((await search({ search: 'ABC%_\\!' })).body)).toEqual([id]);
      expect(ids((await search({ search: "Cot' OR 1=1 --" })).body)).toEqual([]);
      expect((await search({ search: '%_!' })).status).toBe(422);
      expect((await search({ search: 'abc', unexpected: true })).status).toBe(422);
      expect(
        (await search({ search: 'abc' }, appFor(), tenant.workspaceId, '?search=abc')).status
      ).toBe(422);
      expect(
        (
          await search(
            { search: 'cotton' },
            appFor(tenant, WorkspaceRole.AGENT, tenant.memberId, false)
          )
        ).status
      ).toBe(401);
      expect((await search({ search: 'cotton' }, appFor(null))).status).toBe(404);
      expect((await search({ search: 'cotton' }, appFor(), other.workspaceId)).status).toBe(404);
    });

    it('exercises actual indexed candidate search on a selectively matched synthetic dataset', async () => {
      const built = buildOrder(tenant);
      const o = built.order;
      // Bulk fixture, not application write path; real table constraints and immutable history still run.
      await db.transaction(async (tx) => {
        await tx.execute(sql`insert into orders (workspace_id, order_sequence, customer_id, currency, payment_status, subtotal_minor, discount_minor, tax_minor, shipping_minor, total_minor, line_count, ship_recipient_name, ship_phone, ship_line1, ship_city, ship_state, ship_postal_code, ship_country, created_by_member_id, idempotency_key, request_hash)
          select ${o.workspaceId}, n, ${o.customerId}, ${o.currency}, ${o.paymentStatus}, ${o.subtotalMinor}, ${o.discountMinor}, ${o.taxMinor}, ${o.shippingMinor}, ${o.totalMinor}, 1, ${o.shipRecipientName}, ${o.shipPhone}, ${o.shipLine1}, ${o.shipCity}, ${o.shipState}, ${o.shipPostalCode}, ${o.shipCountry}, ${o.createdByMemberId}, 'search-fixture-' || n, ${o.requestHash}
          from generate_series(1, 4000) n`);
        const item = built.items('unused')[0]!;
        await tx.execute(sql`insert into order_items (workspace_id, order_id, position, variant_id, product_name, sku, quantity, unit_price_minor, discount_minor, tax_basis_points, gross_minor, net_minor, tax_minor, total_minor)
          select workspace_id,id,1,${item.variantId},case when order_sequence=4000 then 'Unique SearchNeedleXYZ' else 'Ordinary item ' || order_sequence end, 'SKU-' || order_sequence, ${item.quantity}, ${item.unitPriceMinor}, ${item.discountMinor}, ${item.taxBasisPoints}, ${item.grossMinor}, ${item.netMinor}, ${item.taxMinor}, ${item.totalMinor} from orders where workspace_id=${tenant.workspaceId}::uuid`);
      });
      await db.execute(sql`vacuum (analyze) orders`);
      await db.execute(sql`vacuum (analyze) order_items`);
      await db.execute(sql`vacuum (analyze) customers`);
      const indexRows = await db.execute<{ indexname: string }>(
        sql`select indexname from pg_indexes where schemaname='public' and indexname in ('orders_number_trgm','order_items_name_trgm','order_items_sku_trgm','customers_active_name_trgm','customers_active_phone_trgm')`
      );
      expect(indexRows).toHaveLength(5);
      const plan = await db.execute(
        sql`explain (analyze, buffers, format json) select id from orders where workspace_id=${tenant.workspaceId}::uuid and ${orderSearchPredicate(tenant.workspaceId, 'SearchNeedleXYZ', true)} order by order_sequence desc limit 26`
      );
      const planText = JSON.stringify(plan);
      // Natural planner (no enable_seqscan overrides): at least the selective product-title branch uses its trigram index.
      expect(planText).toContain('order_items_name_trgm');
      const found = await search({ search: 'SearchNeedleXYZ' });
      expect(found.status).toBe(200);
      expect(found.body.items).toHaveLength(1);
      expect(found.body.items[0].orderNumber).toBe('ORD-004000');
    });
  });

  describe('list', () => {
    it('returns an empty page for a workspace with no orders', async () => {
      const result = await list();
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ items: [], nextCursor: null });
    });

    it('lists only this workspace, newest first, with the summary shape and no internal fields', async () => {
      const [first, second] = await seedOrders(tenant, 2, (index) => ({
        internalNote: `${INTERNAL_NOTE}-${index}`,
      }));
      await seedOrders(other, 3);
      const result = await list();
      expect(result.status).toBe(200);
      expect(ids(result.body)).toEqual([second!.id, first!.id]);
      expect(result.body.nextCursor).toBeNull();
      expect(result.body.items[0]).toEqual({
        id: second!.id,
        orderNumber: 'ORD-000002',
        customerId: tenant.customerId,
        conversationId: null,
        currency: 'INR',
        status: 'new',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
        lineCount: 1,
        unitCount: 2,
        totalMinor: 21_000,
        payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 21_000 },
        createdAt: second!.createdAt.toISOString(),
        updatedAt: second!.updatedAt.toISOString(),
      });
      for (const secret of [
        INTERNAL_NOTE,
        tenant.workspaceId,
        tenant.memberId,
        first!.idempotencyKey,
        first!.requestHash,
        other.workspaceId,
        other.customerId,
      ]) {
        expect(result.text).not.toContain(secret);
      }
    });

    it('pages without duplicates or gaps even when every order shares one created_at', async () => {
      const created = await seedOrders(tenant, 7);
      expect(new Set(created.map((order) => order.createdAt.getTime())).size).toBe(1);
      const expected = [...created].reverse().map((order) => order.id);

      const seen: string[] = [];
      let cursor: string | null = null;
      const pageSizes: number[] = [];
      do {
        const query: string = `?limit=3${cursor ? `&cursor=${cursor}` : ''}`;
        const page = await list(query);
        expect(page.status).toBe(200);
        pageSizes.push(page.body.items.length);
        seen.push(...ids(page.body));
        cursor = page.body.nextCursor;
      } while (cursor);

      expect(pageSizes).toEqual([3, 3, 1]);
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it('does not duplicate or skip when a newer order arrives between pages', async () => {
      const created = await seedOrders(tenant, 5);
      const first = await list('?limit=2');
      await seedOrders(tenant, 1);
      const second = await list(`?limit=2&cursor=${first.body.nextCursor}`);
      const third = await list(`?limit=2&cursor=${second.body.nextCursor}`);
      expect([...ids(first.body), ...ids(second.body), ...ids(third.body)]).toEqual(
        [...created].reverse().map((order) => order.id)
      );
      expect(third.body.nextCursor).toBeNull();
    });

    it('ends exactly on a full last page with no cursor', async () => {
      await seedOrders(tenant, 4);
      const page = await list('?limit=4');
      expect(page.body.items).toHaveLength(4);
      expect(page.body.nextCursor).toBeNull();
    });

    it('uses a default page of 25 and honours the 100 maximum', async () => {
      await seedOrders(tenant, 26);
      const page = await list();
      expect(page.body.items).toHaveLength(25);
      expect(page.body.nextCursor).toEqual(expect.any(String));
      expect((await list('?limit=100')).body.items).toHaveLength(26);
      for (const limit of ['0', '101', '-5', '2.5', 'many']) {
        const refused = await list(`?limit=${limit}`);
        expect(refused.status).toBe(422);
        expect(refused.body.error.fields).toHaveProperty('limit');
      }
    });

    it('refuses a cursor it did not issue', async () => {
      await seedOrders(tenant, 2);
      for (const cursor of [
        'garbage',
        Buffer.from('{"v":1,"s":"2"}').toString('base64url'),
        Buffer.from('{"v":9,"s":2}').toString('base64url'),
        `${encodeOrderCursor(2)}x`,
      ]) {
        const refused = await list(`?cursor=${cursor}`);
        expect(refused.status).toBe(422);
        expect(refused.body.error.fields).toHaveProperty('cursor');
      }
    });

    it('applies a cursor only inside the caller workspace', async () => {
      await seedOrders(tenant, 2);
      const foreign = await seedOrders(other, 6);
      const cursor = encodeOrderCursor(foreign.at(-1)!.orderSequence);
      const result = await list(`?cursor=${cursor}`);
      expect(result.status).toBe(200);
      expect(ids(result.body)).toHaveLength(2);
      expect(result.text).not.toContain(foreign[0]!.id);
    });

    it('filters by each of the four independent states', async () => {
      const [fresh, confirmed, packed, returned] = await seedOrders(tenant, 4);
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, confirmed!.id));
      await db
        .update(orders)
        .set({ status: 'confirmed', fulfilmentStatus: 'packed' })
        .where(eq(orders.id, packed!.id));
      await db
        .update(orders)
        .set({ status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' })
        .where(eq(orders.id, returned!.id));
      await addPaymentEntry(db, tenant, fresh!.id, 'payment', 21_000);

      expect(ids((await list('?status=new')).body)).toEqual([fresh!.id]);
      expect(ids((await list('?status=confirmed')).body)).toEqual([packed!.id, confirmed!.id]);
      expect(ids((await list('?status=returned')).body)).toEqual([returned!.id]);
      expect(ids((await list('?fulfilmentStatus=packed')).body)).toEqual([packed!.id]);
      expect(ids((await list('?returnStatus=received')).body)).toEqual([returned!.id]);
      expect(ids((await list('?paymentStatus=paid')).body)).toEqual([fresh!.id]);
      expect((await list('?paymentStatus=unpaid')).body.items).toHaveLength(3);
      expect((await list('?status=cancelled')).body).toEqual({ items: [], nextCursor: null });
      expect(ids((await list('?status=confirmed&fulfilmentStatus=packed')).body)).toEqual([
        packed!.id,
      ]);
    });

    it('filters by customer and never matches another workspace customer', async () => {
      const [mine] = await seedOrders(tenant, 1);
      await seedOrders(other, 2);
      expect(ids((await list(`?customerId=${tenant.customerId}`)).body)).toEqual([mine!.id]);
      expect(ids((await list(`?customerId=${tenant.customerId.toUpperCase()}`)).body)).toEqual([
        mine!.id,
      ]);
      expect((await list(`?customerId=${other.customerId}`)).body.items).toEqual([]);
      expect((await list(`?customerId=${randomUUID()}`)).body.items).toEqual([]);
    });

    it('finds an order by its exact order number only inside the workspace', async () => {
      const [first, second] = await seedOrders(tenant, 2);
      await seedOrders(other, 2);
      expect(ids((await list('?orderNumber=ORD-000002')).body)).toEqual([second!.id]);
      expect(ids((await list('?orderNumber=ord-000001')).body)).toEqual([first!.id]);
      expect((await list('?orderNumber=ORD-000099')).body.items).toEqual([]);
      expect((await list('?orderNumber=ORD-0000')).status).toBe(422);
    });

    it('filters by a created window, inclusive of the start and exclusive of the end', async () => {
      const days = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'];
      const created = await seedOrders(tenant, 4, (index) => ({
        createdAt: new Date(`${days[index]}T00:00:00.000Z`),
      }));
      const [first, second, third, fourth] = created.map((order) => order.id);
      const window = async (query: string) => ids((await list(query)).body);
      expect(await window('?createdFrom=2026-11-29T00:00:00.000Z')).toEqual([
        fourth,
        third,
        second,
      ]);
      expect(await window('?createdTo=2026-11-30T00:00:00.000Z')).toEqual([second, first]);
      expect(
        await window('?createdFrom=2026-11-29T00:00:00.000Z&createdTo=2026-12-01T00:00:00.000Z')
      ).toEqual([third, second]);
      expect(await window('?createdFrom=2026-12-02T00:00:00.000Z')).toEqual([]);
      expect(
        await window(
          '?createdFrom=2026-11-30T05:30:00%2B05:30&createdTo=2026-11-30T05:30:01%2B05:30'
        )
      ).toEqual([third]);
      const reversed = await list(
        '?createdFrom=2026-12-01T00:00:00.000Z&createdTo=2026-11-01T00:00:00.000Z'
      );
      expect(reversed.status).toBe(422);
    });

    it('rejects unknown parameters, including a workspace', async () => {
      for (const query of [`?workspaceId=${other.workspaceId}`, '?q=test-only', '?sort=asc']) {
        const refused = await list(query);
        expect(refused.status).toBe(422);
        expect(refused.body.error.code).toBe('validation_failed');
      }
    });

    it('keeps filters, pages and tenant scoping together', async () => {
      await seedOrders(other, 3);
      const created = await seedOrders(tenant, 5);
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, created[1]!.id));
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, created[3]!.id));
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, created[4]!.id));
      const first = await list('?status=confirmed&limit=2');
      const second = await list(`?status=confirmed&limit=2&cursor=${first.body.nextCursor}`);
      expect(ids(first.body)).toEqual([created[4]!.id, created[3]!.id]);
      expect(ids(second.body)).toEqual([created[1]!.id]);
      expect(second.body.nextCursor).toBeNull();
    });

    it('summarises lines and payments per order from one consistent read', async () => {
      const [single] = await seedOrders(tenant, 1);
      const multi = await createOrder(db, tenant, [
        { quantity: 3 },
        { quantity: 1, discountMinor: 500 },
      ]);
      await addPaymentEntry(db, tenant, multi.order.id, 'payment', 10_000);
      await addPaymentEntry(db, tenant, multi.order.id, 'refund', 2_500);
      const result = await list();
      const byId = new Map(
        result.body.items.map((item: { id: string }) => [item.id, item] as const)
      );
      expect(byId.get(multi.order.id)).toMatchObject({
        lineCount: 2,
        unitCount: 4,
        paymentStatus: 'partially_paid',
        totalMinor: multi.order.totalMinor,
        payment: {
          paidMinor: 10_000,
          refundedMinor: 2_500,
          netPaidMinor: 7_500,
          remainingMinor: multi.order.totalMinor - 7_500,
        },
      });
      expect(byId.get(single!.id)).toMatchObject({ lineCount: 1, unitCount: 2 });
    });

    it('shows a linked conversation only to a member who can read the inbox', async () => {
      const receipt = await receive(tenant.workspaceId, db, {
        channelId: tenant.channelId,
        providerMessageId: randomUUID(),
        kind: 'text',
        origin: 'customer',
        content: 'Hello',
        identityRef: '9199' + Math.floor(Math.random() * 1e8),
        providerCreatedAt: new Date(Date.now() - 1000),
      });
      if (receipt.status !== 'inserted') throw new Error('Fixture failed');
      const [order] = await seedOrders(tenant, 1, () => ({
        conversationId: receipt.conversationId,
      }));
      const withoutInbox = AGENT.filter((permission) => permission !== 'inbox.read');

      const visible = await list();
      expect(visible.body.items[0].conversationId).toBe(receipt.conversationId);
      const hidden = await listOrders(db, {
        workspaceId: tenant.workspaceId,
        permissions: withoutInbox,
        query: { limit: 25 },
      });
      expect(hidden.items[0]!.conversationId).toBeNull();
      const hiddenDetail = await getOrder(db, {
        workspaceId: tenant.workspaceId,
        permissions: withoutInbox,
        orderId: order!.id,
      });
      expect(hiddenDetail!.conversationId).toBeNull();
      expect((await detail(order!.id)).body.order.conversationId).toBe(receipt.conversationId);
    });

    it('needs a signed-in member of this workspace', async () => {
      await seedOrders(tenant, 1);
      const signedOut = new Hono().route(
        '/',
        createOrderRoutes({
          ...UNUSED_FULFILMENT_STEPS,
          getSessionUser: async () => null,
          findMembership: async () => null,
          createOrder: async () => {
            throw new Error('Not used.');
          },
          createEnabled: false,
          manualCreateEnabled: false,
          listOrders: (request) => listOrders(db, request),
          readOrder: (request) => getOrder(db, request),
          confirmOrder: async () => {
            throw new Error('Not used.');
          },
          cancelOrder: async () => {
            throw new Error('Not used.');
          },
        })
      );
      expect((await signedOut.request(base())).status).toBe(401);
      expect((await list('', appFor(other), tenant.workspaceId)).status).toBe(404);
      expect((await list('', appFor(tenant), other.workspaceId)).status).toBe(404);
    });
  });

  describe('detail', () => {
    /** Inserts an order whose lines carry a cost price and whose row carries an internal note. */
    async function sensitiveOrder() {
      const built = buildOrder(
        tenant,
        [{ quantity: 2 }, { quantity: 1, discountMinor: 200 }],
        4_000
      );
      return db.transaction(async (tx) => {
        const rows = await tx.execute<{ allocate_order_sequence: number }>(
          sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
        );
        const [order] = await tx
          .insert(orders)
          .values({
            ...built.order,
            orderSequence: rows[0]!.allocate_order_sequence,
            shipRecipientName: TEST_SHIPPING_ADDRESS.recipientName,
            shipPhone: TEST_SHIPPING_ADDRESS.phone,
            shipLine1: TEST_SHIPPING_ADDRESS.line1,
            shipCity: TEST_SHIPPING_ADDRESS.city,
            shipState: TEST_SHIPPING_ADDRESS.state,
            shipPostalCode: TEST_SHIPPING_ADDRESS.postalCode,
            shipCountry: TEST_SHIPPING_ADDRESS.country,
            notes: 'Please gift wrap',
            internalNote: INTERNAL_NOTE,
          })
          .returning();
        await tx
          .insert(orderItems)
          .values(
            built.items(order!.id).map((item) => ({ ...item, purchasePriceMinor: COST_PRICE }))
          );
        return order!;
      });
    }

    it('returns the order with line snapshots in position order, totals, address and notes', async () => {
      const order = await sensitiveOrder();
      const result = await detail(order.id);
      expect(result.status).toBe(200);
      const body = result.body.order;
      expect(body).toMatchObject({
        id: order.id,
        orderNumber: 'ORD-000001',
        customerId: tenant.customerId,
        conversationId: null,
        currency: 'INR',
        status: 'new',
        paymentStatus: 'unpaid',
        fulfilmentStatus: 'unfulfilled',
        returnStatus: 'none',
        notes: 'Please gift wrap',
        shippingAddress: TEST_SHIPPING_ADDRESS,
        totals: {
          subtotalMinor: order.subtotalMinor,
          discountMinor: 200,
          taxMinor: order.taxMinor,
          shippingMinor: 4_000,
          totalMinor: order.totalMinor,
        },
        payment: {
          paidMinor: 0,
          refundedMinor: 0,
          netPaidMinor: 0,
          remainingMinor: order.totalMinor,
        },
      });
      expect(body.items).toHaveLength(2);
      expect(body.items.map((item: { quantity: number }) => item.quantity)).toEqual([2, 1]);
      expect(Object.keys(body.items[0]).sort()).toEqual(
        [
          'discountMinor',
          'grossMinor',
          'lineId',
          'netMinor',
          'productName',
          'quantity',
          'sku',
          'taxBasisPoints',
          'taxMinor',
          'totalMinor',
          'unitPriceMinor',
          'variantId',
          'variantLabel',
        ].sort()
      );
    });

    it('never exposes tenant, actor, idempotency, cost, internal note or ledger detail', async () => {
      const order = await sensitiveOrder();
      await db.insert(orderPaymentEntries).values({
        workspaceId: tenant.workspaceId,
        orderId: order.id,
        kind: 'payment',
        amountMinor: 1_000,
        method: 'upi',
        reference: LEDGER_REFERENCE,
        recordedByMemberId: tenant.memberId,
        idempotencyKey: 'pay-' + randomUUID(),
        requestHash: fakeRequestHash(),
      });
      const result = await detail(order.id);
      expect(result.status).toBe(200);
      const keys = Object.keys(result.body.order);
      for (const forbidden of [
        'workspaceId',
        'createdByMemberId',
        'idempotencyKey',
        'requestHash',
        'internalNote',
        'purchasePriceMinor',
      ]) {
        expect(keys).not.toContain(forbidden);
      }
      // The order version is public: pack and unpack take it back as their precondition.
      expect(result.body.order.version).toEqual(expect.any(Number));
      expect(result.body.order.version).toBeGreaterThanOrEqual(1);
      for (const secret of [
        INTERNAL_NOTE,
        LEDGER_REFERENCE,
        tenant.workspaceId,
        tenant.memberId,
        order.idempotencyKey,
        order.requestHash,
        `"purchasePriceMinor"`,
        `:${COST_PRICE}`,
      ]) {
        expect(result.text).not.toContain(secret);
      }
    });

    it('keeps the line snapshots fixed when the catalog changes afterwards', async () => {
      const created = await createOrder(db, tenant, [{ quantity: 2 }]);
      const before = (await detail(created.order.id)).body.order;
      await db
        .update(products)
        .set({ name: 'Renamed product' })
        .where(eq(products.id, tenant.productId));
      await db
        .update(productVariants)
        .set({ label: 'XXL / Red', salePriceMinor: 99_999, taxBasisPoints: 1_800, sku: 'NEW-SKU' })
        .where(eq(productVariants.id, tenant.variantId));
      const after = (await detail(created.order.id)).body.order;
      expect(after.items).toEqual(before.items);
      expect(after.items[0]).toMatchObject({
        productName: 'Cotton kurta',
        variantLabel: 'M / Blue',
        sku: 'KUR-M-BL',
        unitPriceMinor: 10_000,
        taxBasisPoints: 500,
      });
      expect(after.totals).toEqual(before.totals);
    });

    it('summarises payments and refunds from the ledger and agrees with the list', async () => {
      const created = await createOrder(db, tenant, [{ quantity: 2 }]);
      const id = created.order.id;
      await addPaymentEntry(db, tenant, id, 'payment', 5_000);
      await addPaymentEntry(db, tenant, id, 'refund', 1_000);
      const opened = (await detail(id)).body.order;
      expect(opened.paymentStatus).toBe('partially_paid');
      expect(opened.payment).toEqual({
        paidMinor: 5_000,
        refundedMinor: 1_000,
        netPaidMinor: 4_000,
        remainingMinor: 17_000,
      });
      expect((await list()).body.items[0].payment).toEqual(opened.payment);

      await addPaymentEntry(db, tenant, id, 'payment', 17_000);
      const paid = (await detail(id)).body.order;
      expect(paid.paymentStatus).toBe('paid');
      expect(paid.payment).toEqual({
        paidMinor: 22_000,
        refundedMinor: 1_000,
        netPaidMinor: 21_000,
        remainingMinor: 0,
      });
    });

    it('keeps the ledger-derived remaining on a refunded order that is still open', async () => {
      const created = await createOrder(db, tenant, [{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, created.order.id, 'payment', 21_000);
      await addPaymentEntry(db, tenant, created.order.id, 'refund', 21_000);
      const opened = (await detail(created.order.id)).body.order;
      expect(opened.status).toBe('new');
      expect(opened.paymentStatus).toBe('refunded');
      expect(opened.payment).toMatchObject({ netPaidMinor: 0, remainingMinor: 21_000 });
      await db
        .update(orders)
        .set({ status: 'delivered', fulfilmentStatus: 'delivered' })
        .where(eq(orders.id, created.order.id));
      const delivered = (await detail(created.order.id)).body.order;
      expect(delivered).toMatchObject({ status: 'delivered', paymentStatus: 'refunded' });
      expect(delivered.payment).toMatchObject({ netPaidMinor: 0, remainingMinor: 21_000 });
    });

    it('shows nothing collectible on a returned order, in detail and list, and keeps the ledger', async () => {
      const refunded = await createOrder(db, tenant, [{ quantity: 2 }]);
      const outstanding = await createOrder(db, tenant, [{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, refunded.order.id, 'payment', 21_000);
      await addPaymentEntry(db, tenant, refunded.order.id, 'refund', 21_000);
      await addPaymentEntry(db, tenant, outstanding.order.id, 'payment', 5_000);
      for (const order of [refunded, outstanding]) {
        await db
          .update(orders)
          .set({ status: 'returned', fulfilmentStatus: 'delivered', returnStatus: 'received' })
          .where(eq(orders.id, order.order.id));
      }
      const listed = (await list()).body.items as {
        id: string;
        status: string;
        paymentStatus: string;
        payment: Record<string, number>;
      }[];
      const expected = [
        [
          refunded.order.id,
          'refunded',
          { paidMinor: 21_000, refundedMinor: 21_000, netPaidMinor: 0 },
        ],
        [
          outstanding.order.id,
          'partially_paid',
          { paidMinor: 5_000, refundedMinor: 0, netPaidMinor: 5_000 },
        ],
      ] as const;
      for (const [id, paymentStatus, sums] of expected) {
        const opened = (await detail(id)).body.order;
        expect(opened).toMatchObject({ status: 'returned', paymentStatus });
        expect(opened.payment).toEqual({ ...sums, remainingMinor: 0 });
        expect(listed.find((item) => item.id === id)).toMatchObject({
          status: 'returned',
          paymentStatus,
          payment: { ...sums, remainingMinor: 0 },
        });
      }
    });

    it('shows nothing collectible on a cancelled order, in detail and list, and keeps the ledger net', async () => {
      const unpaid = await createOrder(db, tenant, [{ quantity: 2 }]);
      const paid = await createOrder(db, tenant, [{ quantity: 2 }]);
      const refunded = await createOrder(db, tenant, [{ quantity: 2 }]);
      await addPaymentEntry(db, tenant, paid.order.id, 'payment', 5_000);
      await addPaymentEntry(db, tenant, refunded.order.id, 'payment', 5_000);
      await addPaymentEntry(db, tenant, refunded.order.id, 'refund', 5_000);
      for (const order of [unpaid, paid, refunded]) {
        await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.order.id));
      }
      const expected = [
        [unpaid.order.id, 'unpaid', 0],
        [paid.order.id, 'partially_paid', 5_000],
        [refunded.order.id, 'refunded', 0],
      ] as const;
      const listed = (await list()).body.items as {
        id: string;
        status: string;
        paymentStatus: string;
        payment: { netPaidMinor: number; remainingMinor: number };
      }[];
      for (const [id, paymentStatus, netPaidMinor] of expected) {
        const opened = (await detail(id)).body.order;
        expect(opened).toMatchObject({ status: 'cancelled', paymentStatus });
        expect(opened.payment).toMatchObject({ netPaidMinor, remainingMinor: 0 });
        expect(listed.find((item) => item.id === id)).toMatchObject({
          status: 'cancelled',
          paymentStatus,
          payment: { netPaidMinor, remainingMinor: 0 },
        });
      }
    });

    it('reports a zero-total order as paid with nothing remaining', async () => {
      const free = await createOrder(db, tenant, [{ quantity: 1, unitPriceMinor: 0 }]);
      expect(free.order.totalMinor).toBe(0);
      const opened = (await detail(free.order.id)).body.order;
      expect(opened.paymentStatus).toBe('paid');
      expect(opened.payment).toEqual({
        paidMinor: 0,
        refundedMinor: 0,
        netPaidMinor: 0,
        remainingMinor: 0,
      });
      expect((await list()).body.items[0]).toMatchObject({ paymentStatus: 'paid', lineCount: 1 });
    });

    it('reads while the create gate is off, and order creation stays refused', async () => {
      await createOrder(db, tenant);
      expect((await list()).status).toBe(200);
      const refused = await appFor().request(base(), { method: 'POST' });
      expect(refused.status).toBe(503);
    });

    it('answers one identical 404 for a missing, malformed or other-workspace id', async () => {
      const mine = await createOrder(db, tenant);
      const foreign = await createOrder(db, other);
      const missing = await detail(randomUUID());
      const malformed = await detail('not-a-uuid');
      const crossTenant = await detail(foreign.order.id);
      for (const result of [missing, malformed, crossTenant]) {
        expect(result.status).toBe(404);
        expect(result.body.error.code).toBe('not_found');
      }
      expect(malformed.body).toEqual(missing.body);
      expect(crossTenant.body).toEqual(missing.body);
      expect(crossTenant.text).not.toContain(foreign.order.orderNumber);
      expect((await detail(mine.order.id.toUpperCase())).status).toBe(200);
    });

    it('does not let a member of one workspace read another through the path', async () => {
      const foreign = await createOrder(db, other);
      const viaForeignPath = await detail(foreign.order.id, appFor(tenant), other.workspaceId);
      expect(viaForeignPath.status).toBe(404);
      expect(viaForeignPath.body.error.code).toBe('workspace_not_found');
      expect(
        (
          await detail(
            foreign.order.id,
            appFor(other, WorkspaceRole.AGENT, other.userId),
            other.workspaceId
          )
        ).status
      ).toBe(200);
    });

    it('rejects an order id that belongs to the right workspace only by sequence', async () => {
      const mine = await createOrder(db, tenant);
      const foreign = await createOrder(db, other);
      expect(mine.order.orderNumber).toBe(foreign.order.orderNumber);
      const result = await detail(foreign.order.id);
      expect(result.status).toBe(404);
    });
  });

  describe('query plan', () => {
    /** Explains a statement with sequential scans disabled, so only an available index can satisfy it. */
    async function plan(statement: ReturnType<typeof sql>) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`set local enable_seqscan = off`);
        await tx.execute(sql`set local enable_bitmapscan = off`);
        const rows = await tx.execute<Record<string, string>>(sql`explain ${statement}`);
        return rows.map((row) => row['QUERY PLAN']).join('\n');
      });
    }

    it('pages by order sequence on the existing unique index, with no sort', async () => {
      await seedOrders(tenant, 3);
      const text = await plan(
        sql`select id from orders where workspace_id = ${tenant.workspaceId}::uuid and order_sequence < 3 order by order_sequence desc limit 26`
      );
      expect(text).toContain('Index Scan Backward using orders_key_1');
      expect(text).not.toContain('Sort');
    });

    it('has a unique workspace-and-order-number index for the exact number lookup', async () => {
      // A near-empty table gives the planner no reason to prefer it, so check the index definition itself.
      const rows = await db.execute<{ indexdef: string }>(
        sql`select indexdef from pg_indexes where tablename = 'orders' and indexname = 'orders_key_3'`
      );
      expect(rows[0]?.indexdef).toMatch(/UNIQUE.*\(workspace_id, order_number\)/);
    });

    it('loads lines and ledger rows by their tenant-and-order indexes', async () => {
      const created = await createOrder(db, tenant);
      const lines = await plan(
        sql`select position from order_items where workspace_id = ${tenant.workspaceId}::uuid and order_id = ${created.order.id}::uuid order by position`
      );
      expect(lines).toContain('order_items_key_1');
      const ledger = await plan(
        sql`select kind from order_payment_entries where workspace_id = ${tenant.workspaceId}::uuid and order_id = ${created.order.id}::uuid`
      );
      expect(ledger).toContain('order_payment_entries_idx_0');
    });
  });
});
