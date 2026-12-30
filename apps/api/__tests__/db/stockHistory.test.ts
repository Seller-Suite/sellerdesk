import {
  STOCK_HISTORY_CURSOR_MESSAGE,
  STOCK_HISTORY_MAX_LIMIT,
  WorkspaceRole,
  WorkspaceStatus,
  permissionsForRole,
  type StockHistoryResponse,
} from '@repo/contracts';
import {
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { count, eq, inArray, sql } from 'drizzle-orm';

import {
  encodeStockHistoryCursor,
  normalizeStockHistoryFilters,
} from '../../src/modules/inventory/cursor';
import { createInventoryRoutes } from '../../src/modules/inventory/routes';
import { readStockHistory } from '../../src/modules/inventory/readStockHistory';
import { createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

describe('stock movement history (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let other: OrderTenant;
  let role: WorkspaceRole;
  let tenantUserId: string;
  let otherUserId: string;
  let secondVariantId: string;
  let secondProductId: string;
  let orderId: string;
  let orderNumber: string;
  let ids: Record<'opening' | 'reserve' | 'deduct' | 'restock' | 'found' | 'damaged', string>;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });

  /** Adds a second product and variant to a tenant, for filter tests. */
  async function addSecondVariant(owner: OrderTenant) {
    const [product] = await db
      .insert(products)
      .values({ workspaceId: owner.workspaceId, name: 'Silk scarf' })
      .returning();
    const [variant] = await db
      .insert(productVariants)
      .values({
        workspaceId: owner.workspaceId,
        productId: product!.id,
        sku: 'SCF-1',
        label: 'Red',
        salePriceMinor: 5000,
        taxBasisPoints: 0,
        onHand: 0,
      })
      .returning();
    return { productId: product!.id, variantId: variant!.id };
  }

  /** The account that holds a membership row. */
  async function userIdOf(memberId: string) {
    const [row] = await db
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.id, memberId));
    return row!.userId!;
  }

  /** Sets the role stored for the acting members, which the read re-checks in the database. */
  async function setStoredRole(next: WorkspaceRole) {
    role = next;
    await db
      .update(workspaceMembers)
      .set({ role: next })
      .where(inArray(workspaceMembers.id, [tenant.memberId, other.memberId]));
  }

  beforeEach(async () => {
    await test.truncateAll();
    tenant = await orderTenant(db);
    other = await orderTenant(db);
    tenantUserId = await userIdOf(tenant.memberId);
    otherUserId = await userIdOf(other.memberId);
    ({ variantId: secondVariantId, productId: secondProductId } = await addSecondVariant(tenant));
    const created = await createOrder(db, tenant, [{ quantity: 2 }]);
    orderId = created.order.id;
    orderNumber = created.order.orderNumber!;
    const itemId = created.items[0]!.id;

    const otherOrder = await createOrder(db, other, [{ quantity: 1 }]);
    await db.insert(stockMovements).values({
      workspaceId: other.workspaceId,
      variantId: other.variantId,
      kind: 'adjustment',
      quantity: 99,
      reason: 'OTHER-TENANT-SECRET',
      createdByMemberId: other.memberId,
      createdAt: at(5),
    });
    await db.insert(stockMovements).values({
      workspaceId: other.workspaceId,
      variantId: other.variantId,
      orderItemId: otherOrder.items[0]!.id,
      kind: 'reserve',
      quantity: 1,
      createdAt: at(6),
    });

    const inserted = await db
      .insert(stockMovements)
      .values([
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          kind: 'adjustment',
          quantity: 20,
          reason: 'Opening count',
          createdByMemberId: tenant.memberId,
          createdAt: at(0),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: itemId,
          kind: 'reserve',
          quantity: 2,
          createdByMemberId: tenant.memberId,
          createdAt: at(10),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: itemId,
          kind: 'deduct',
          quantity: 2,
          createdByMemberId: tenant.memberId,
          createdAt: at(20),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: tenant.variantId,
          orderItemId: itemId,
          kind: 'restock',
          quantity: 1,
          inspected: true,
          createdAt: at(30),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: 5,
          reason: 'Found stock',
          createdByMemberId: tenant.memberId,
          createdAt: at(40),
        },
        {
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment',
          quantity: -2,
          reason: 'Damaged',
          createdByMemberId: tenant.memberId,
          createdAt: at(40),
        },
      ])
      .returning();
    ids = {
      opening: inserted[0]!.id,
      reserve: inserted[1]!.id,
      deduct: inserted[2]!.id,
      restock: inserted[3]!.id,
      found: inserted[4]!.id,
      damaged: inserted[5]!.id,
    };
    await setStoredRole(WorkspaceRole.ADMIN);
  });

  /** Reads one page as a member, claiming exactly the permissions of the role. */
  function read(
    query: Record<string, unknown> = {},
    as: {
      workspaceId?: string;
      memberId?: string;
      userId?: string;
      claimed?: WorkspaceRole;
    } = {}
  ): Promise<StockHistoryResponse> {
    return readStockHistory(db, {
      workspaceId: as.workspaceId ?? tenant.workspaceId,
      memberId: as.memberId ?? tenant.memberId,
      userId: as.userId ?? tenantUserId,
      permissions: permissionsForRole(as.claimed ?? role),
      query: { limit: 25, ...query },
    });
  }

  /** Reads every page with the given page size, returning the ids in order. */
  async function readAll(limit: number, query: Record<string, unknown> = {}) {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await read({ ...query, limit, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 50);
    return { seen, pages };
  }

  it('lists the workspace ledger newest first with exact signed deltas and no invented levels', async () => {
    const page = await read();
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((item) => item.kind)).toEqual([
      'adjustment',
      'adjustment',
      'restock',
      'deduct',
      'reserve',
      'adjustment',
    ]);
    const byId = new Map(page.items.map((item) => [item.id, item]));
    expect(byId.get(ids.opening)).toMatchObject({
      source: 'manual_adjustment',
      onHandDelta: 20,
      reservedDelta: 0,
      availableDelta: 20,
      occurredAt: at(0).toISOString(),
      note: 'Opening count',
      order: null,
      actor: { memberId: tenant.memberId, displayName: 'Seller' },
    });
    expect(byId.get(ids.reserve)).toMatchObject({
      source: 'order',
      onHandDelta: 0,
      reservedDelta: 2,
      availableDelta: -2,
      order: { id: orderId, orderNumber },
      note: null,
    });
    expect(byId.get(ids.deduct)).toMatchObject({
      onHandDelta: -2,
      reservedDelta: -2,
      availableDelta: 0,
    });
    expect(byId.get(ids.restock)).toMatchObject({
      onHandDelta: 1,
      reservedDelta: 0,
      availableDelta: 1,
      actor: null,
      order: { id: orderId },
    });
    expect(byId.get(ids.damaged)).toMatchObject({ onHandDelta: -2, availableDelta: -2 });
    expect(byId.get(ids.found)!.variant).toMatchObject({
      id: secondVariantId,
      productId: secondProductId,
      productName: 'Silk scarf',
      variantLabel: 'Red',
      sku: 'SCF-1',
    });
    for (const item of page.items) {
      expect(item.availableBefore).toBeNull();
      expect(item.availableAfter).toBeNull();
    }
    expect(page.access).toEqual({ order: true, actor: true, note: true });
  });

  it('never returns another workspace rows, notes or order links', async () => {
    const mine = await read();
    expect(JSON.stringify(mine)).not.toContain('OTHER-TENANT-SECRET');
    expect(mine.items).toHaveLength(6);

    const theirs = await read(
      {},
      { workspaceId: other.workspaceId, memberId: other.memberId, userId: otherUserId }
    );
    expect(theirs.items).toHaveLength(2);
    expect(JSON.stringify(theirs)).not.toContain('Opening count');
    expect(theirs.items.every((item) => item.variant.id === other.variantId)).toBe(true);
    expect(theirs.items.some((item) => item.order?.id === orderId)).toBe(false);
  });

  it('refuses a member used against a workspace that is not theirs', async () => {
    await expect(read({}, { memberId: other.memberId, userId: otherUserId })).rejects.toMatchObject(
      {
        kind: 'forbidden',
      }
    );
    await expect(
      read({}, { workspaceId: other.workspaceId, memberId: tenant.memberId, userId: tenantUserId })
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('treats another workspace variant and product as empty, not as a read', async () => {
    expect((await read({ variantId: other.variantId })).items).toEqual([]);
    expect((await read({ productId: other.productId })).items).toEqual([]);
  });

  it('refuses a removed member', async () => {
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await expect(read()).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it.each([
    [WorkspaceRole.OWNER, { order: true, actor: true, note: true }],
    [WorkspaceRole.ADMIN, { order: true, actor: true, note: true }],
    [WorkspaceRole.MODERATOR, { order: true, actor: true, note: false }],
    [WorkspaceRole.AGENT, { order: true, actor: true, note: false }],
  ])('for a stored %s role the access is %j', async (stored, access) => {
    await setStoredRole(stored);
    const page = await read();
    expect(page.access).toEqual(access);
    const opening = page.items.find((item) => item.id === ids.opening)!;
    expect(opening.note).toBe(access.note ? 'Opening count' : null);
  });

  it('ignores permissions the request claims but the stored role lacks', async () => {
    await setStoredRole(WorkspaceRole.AGENT);
    const page = await read({}, { claimed: WorkspaceRole.OWNER });
    expect(page.access.note).toBe(false);
    expect(page.items.every((item) => item.note === null)).toBe(true);
  });

  it('paginates with a stable cursor, visiting every row once including same-timestamp rows', async () => {
    const full = (await read()).items.map((item) => item.id);
    expect(new Set(full).size).toBe(6);
    for (const size of [1, 2, 4]) {
      const { seen, pages } = await readAll(size);
      expect(seen).toEqual(full);
      expect(pages).toBe(Math.ceil(6 / size));
    }
    const exact = await read({ limit: 6 });
    expect(exact.nextCursor).toBeNull();
    const short = await read({ limit: 5 });
    const rest = await read({ limit: 5, cursor: short.nextCursor! });
    expect(rest.items.map((item) => item.id)).toEqual([full.at(-1)]);
    expect(rest.nextCursor).toBeNull();
  });

  it('keeps earlier pages stable when a newer movement arrives between pages', async () => {
    const first = await read({ limit: 2 });
    const secondBefore = await read({ limit: 2, cursor: first.nextCursor! });
    await db.insert(stockMovements).values({
      workspaceId: tenant.workspaceId,
      variantId: tenant.variantId,
      kind: 'adjustment',
      quantity: 1,
      reason: 'Late arrival',
      createdAt: at(50),
    });
    const secondAfter = await read({ limit: 2, cursor: first.nextCursor! });
    expect(secondAfter).toEqual(secondBefore);
    expect((await read({ limit: 1 })).items[0]!.note).toBe('Late arrival');
  });

  it('filters by product and variant', async () => {
    const scarf = await read({ productId: secondProductId });
    expect(scarf.items.map((item) => item.id).sort()).toEqual([ids.found, ids.damaged].sort());
    const kurta = await read({ variantId: tenant.variantId });
    expect(kurta.items).toHaveLength(4);
    expect(kurta.items.every((item) => item.variant.id === tenant.variantId)).toBe(true);
    expect((await read({ productId: tenant.productId, variantId: secondVariantId })).items).toEqual(
      []
    );
  });

  it('filters by date with an inclusive start and an exclusive end', async () => {
    const window = await read({ from: at(10).toISOString(), to: at(30).toISOString() });
    expect(window.items.map((item) => item.id)).toEqual([ids.deduct, ids.reserve]);
    const open = await read({ from: at(30).toISOString() });
    expect(open.items).toHaveLength(3);
    expect((await read({ to: at(0).toISOString() })).items).toEqual([]);
    const combined = await readAll(1, { variantId: tenant.variantId, from: at(10).toISOString() });
    expect(combined.seen).toEqual([ids.restock, ids.deduct, ids.reserve]);
  });

  it('returns an empty page with access flags for a workspace with no movements', async () => {
    const empty = await orderTenant(db);
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, empty.memberId));
    await expect(
      read(
        {},
        {
          workspaceId: empty.workspaceId,
          memberId: empty.memberId,
          userId: await userIdOf(empty.memberId),
        }
      )
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
      access: { order: true, actor: true, note: true },
    });
  });

  it('shows a null actor and order link when the ledger holds none', async () => {
    const page = await read({ limit: 1, variantId: tenant.variantId });
    expect(page.items[0]).toMatchObject({ id: ids.restock, actor: null });
  });

  it('is read-only: no movement or variant changes', async () => {
    const snapshot = async () => ({
      movements: (await db.select({ total: count() }).from(stockMovements))[0]!.total,
      variants: await db.select().from(productVariants).orderBy(productVariants.id),
    });
    const before = await snapshot();
    await read();
    await readAll(2);
    await expect(snapshot()).resolves.toEqual(before);
  });

  describe('page token', () => {
    /** Every way a token can be wrong must read the same, so it reveals nothing about other rows. */
    async function expectInvalidToken(cursor: string, query: Record<string, unknown> = {}) {
      await expect(read({ ...query, cursor })).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { cursor: STOCK_HISTORY_CURSOR_MESSAGE },
      });
    }

    /** Rewrites the readable text inside a token and re-encodes it. */
    const forge = (token: string, edit: (plain: string) => string) =>
      Buffer.from(edit(Buffer.from(token, 'base64url').toString('utf8')), 'utf8').toString(
        'base64url'
      );

    it('is opaque and bounded, and carries no row id or time in the clear', async () => {
      const token = (await read({ limit: 1 })).nextCursor!;
      expect(token.length).toBeLessThan(256);
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
      for (const id of Object.values(ids)) {
        expect(token).not.toContain(id);
      }
    });

    it('is rejected in another workspace, even for a member of both', async () => {
      const theirs = (
        await read(
          { limit: 1 },
          { workspaceId: other.workspaceId, memberId: other.memberId, userId: otherUserId }
        )
      ).nextCursor!;
      expect(theirs).toBeTruthy();
      await expectInvalidToken(theirs);
      const mine = (await read({ limit: 1 })).nextCursor!;
      await expect(
        read(
          { cursor: mine },
          { workspaceId: other.workspaceId, memberId: other.memberId, userId: otherUserId }
        )
      ).rejects.toMatchObject({
        kind: 'validation_failed',
        fields: { cursor: STOCK_HISTORY_CURSOR_MESSAGE },
      });
    });

    it('is rejected when any filter differs from the one it was issued under', async () => {
      const plain = (await read({ limit: 1 })).nextCursor!;
      await expectInvalidToken(plain, { variantId: tenant.variantId });
      await expectInvalidToken(plain, { productId: tenant.productId });
      await expectInvalidToken(plain, { from: at(0).toISOString() });
      await expectInvalidToken(plain, { to: at(100).toISOString() });

      const filtered = { variantId: tenant.variantId, from: at(10).toISOString(), limit: 1 };
      const token = (await read(filtered)).nextCursor!;
      await expectInvalidToken(token, { ...filtered, from: at(11).toISOString() });
      await expectInvalidToken(token, { ...filtered, variantId: secondVariantId });
      await expectInvalidToken(token, { limit: 1 });
      await expectInvalidToken(token, { ...filtered, to: at(100).toISOString() });
      expect((await read({ ...filtered, cursor: token })).items.length).toBeGreaterThan(0);
    });

    it('accepts the same filters written another way', async () => {
      const first = await read({ limit: 1, from: at(0).toISOString().replace('.000Z', 'Z') });
      const second = await read({
        limit: 1,
        from: at(0).toISOString(),
        cursor: first.nextCursor!,
      });
      expect(second.items).toHaveLength(1);
    });

    it('is rejected when its anchor, time, version or tag is altered, with the same answer', async () => {
      const token = (await read({ limit: 1 })).nextCursor!;
      await expectInvalidToken(
        forge(token, (plain) => plain.replace(/\|[0-9a-f-]{36}\|/, `|${ids.opening}|`))
      );
      await expectInvalidToken(forge(token, (plain) => plain.replace(/^1\|\d+/, '1|1')));
      await expectInvalidToken(forge(token, (plain) => plain.replace(/^1\|/, '2|')));
      const changedTag = forge(
        token,
        (plain) => plain.slice(0, -1) + (plain.endsWith('f') ? '0' : 'f')
      );
      expect(changedTag).not.toBe(token);
      await expectInvalidToken(changedTag);
      await expectInvalidToken('x');
      await expectInvalidToken('not a token');
      await expectInvalidToken('a'.repeat(500));
      await expectInvalidToken(ids.reserve);
    });

    it('is rejected when the tag is valid but the anchor is not an acceptable row', async () => {
      const [theirRow] = await db
        .select({ id: stockMovements.id, createdAt: stockMovements.createdAt })
        .from(stockMovements)
        .where(eq(stockMovements.workspaceId, other.workspaceId));
      const filters = { variantId: tenant.variantId };
      const normalized = normalizeStockHistoryFilters(filters);
      const sign = (anchor: { createdAtMs: number; id: string }, withFilters = normalized) =>
        encodeStockHistoryCursor(tenant.workspaceId, withFilters, anchor);
      const none = normalizeStockHistoryFilters({});

      // Control: a token signed here for a real row inside the selection is accepted.
      const good = sign({ createdAtMs: at(20).getTime(), id: ids.deduct });
      expect((await read({ ...filters, cursor: good })).items.map((item) => item.id)).toEqual([
        ids.reserve,
        ids.opening,
      ]);

      // An id that does not exist.
      await expectInvalidToken(
        sign({ createdAtMs: at(20).getTime(), id: '00000000-0000-4000-8000-000000000000' }),
        filters
      );
      // A real row of another workspace, signed for this workspace.
      await expectInvalidToken(
        encodeStockHistoryCursor(tenant.workspaceId, none, {
          createdAtMs: theirRow!.createdAt.getTime(),
          id: theirRow!.id,
        })
      );
      // A real row of this workspace that the filters exclude (another variant, and outside the window).
      await expectInvalidToken(sign({ createdAtMs: at(40).getTime(), id: ids.found }), filters);
      const windowed = { from: at(10).toISOString(), to: at(30).toISOString() };
      await expectInvalidToken(
        encodeStockHistoryCursor(tenant.workspaceId, normalizeStockHistoryFilters(windowed), {
          createdAtMs: at(0).getTime(),
          id: ids.opening,
        }),
        windowed
      );
      // A real row with the wrong millisecond.
      await expectInvalidToken(
        sign({ createdAtMs: at(20).getTime() + 1, id: ids.deduct }),
        filters
      );
    });
  });

  describe('ordering and bounds', () => {
    /** Adds rows that share one millisecond, so paging has to break ties by id. */
    async function addTied(count: number, atMs: Date) {
      const rows = await db
        .insert(stockMovements)
        .values(
          Array.from({ length: count }, (_value, index) => ({
            workspaceId: tenant.workspaceId,
            variantId: tenant.variantId,
            kind: 'adjustment' as const,
            quantity: index + 1,
            reason: `Tied ${index}`,
            createdAt: atMs,
          }))
        )
        .returning({ id: stockMovements.id });
      return rows.map((row) => row.id);
    }

    it('visits tied timestamps once each, in descending id order, across any page size', async () => {
      const tiedIds = await addTied(7, at(15));
      const expectedTied = [...tiedIds].sort().reverse();
      for (const size of [1, 2, 3, 5]) {
        const { seen } = await readAll(size, {
          from: at(15).toISOString(),
          to: at(16).toISOString(),
        });
        expect(seen).toEqual(expectedTied);
      }
      const full = (await readAll(1)).seen;
      expect(full).toHaveLength(13);
      expect(new Set(full).size).toBe(13);
      expect(
        full.slice(full.indexOf(expectedTied[0]!), full.indexOf(expectedTied[0]!) + 7)
      ).toEqual(expectedTied);
    });

    it('breaks a tie that straddles a page boundary without a gap or a repeat', async () => {
      const tiedIds = await addTied(4, at(25));
      const first = await read({ limit: 2, from: at(25).toISOString(), to: at(26).toISOString() });
      const second = await read({
        limit: 2,
        from: at(25).toISOString(),
        to: at(26).toISOString(),
        cursor: first.nextCursor!,
      });
      expect([...first.items, ...second.items].map((item) => item.id)).toEqual(
        [...tiedIds].sort().reverse()
      );
      expect(second.nextCursor).toBeNull();
    });

    it('keeps millisecond precision: sub-millisecond stored times are rounded by the column and page cleanly', async () => {
      await db.execute(sql`
        insert into stock_movements (workspace_id, variant_id, kind, quantity, reason, created_at)
        values
          (${tenant.workspaceId}::uuid, ${tenant.variantId}::uuid, 'adjustment', 1, 'sub-ms a', '2026-01-02 00:00:00.123456+00'),
          (${tenant.workspaceId}::uuid, ${tenant.variantId}::uuid, 'adjustment', 2, 'sub-ms b', '2026-01-02 00:00:00.1234+00')`);
      const { seen } = await readAll(1, { from: '2026-01-02T00:00:00.123Z' });
      expect(seen).toHaveLength(2);
      const page = await read({ from: '2026-01-02T00:00:00.123Z' });
      for (const item of page.items) {
        expect(item.occurredAt).toBe('2026-01-02T00:00:00.123Z');
      }
      expect((await read({ from: '2026-01-02T00:00:00.124Z' })).items).toEqual([]);
    });

    it('bounds every page to the maximum and walks a longer ledger exactly once', async () => {
      await db.insert(stockMovements).values(
        Array.from({ length: 105 }, (_value, index) => ({
          workspaceId: tenant.workspaceId,
          variantId: secondVariantId,
          kind: 'adjustment' as const,
          quantity: 1,
          reason: `Bulk ${index}`,
          createdAt: at(60 + Math.floor(index / 5)),
        }))
      );
      const first = await read({ limit: STOCK_HISTORY_MAX_LIMIT });
      expect(first.items).toHaveLength(STOCK_HISTORY_MAX_LIMIT);
      expect(first.nextCursor).toBeTruthy();
      const second = await read({ limit: STOCK_HISTORY_MAX_LIMIT, cursor: first.nextCursor! });
      expect(second.items).toHaveLength(111 - STOCK_HISTORY_MAX_LIMIT);
      expect(second.nextCursor).toBeNull();
      const all = [...first.items, ...second.items].map((item) => item.id);
      expect(new Set(all).size).toBe(111);
    });

    it('reports deltas that add up to the ledger without inventing a balance', async () => {
      const { seen } = await readAll(2, { variantId: tenant.variantId });
      expect(seen).toHaveLength(4);
      const items = (await read({ variantId: tenant.variantId })).items;
      expect(items.reduce((sum, item) => sum + item.onHandDelta, 0)).toBe(19);
      expect(items.reduce((sum, item) => sum + item.reservedDelta, 0)).toBe(0);
      expect(items.reduce((sum, item) => sum + item.availableDelta, 0)).toBe(19);
      for (const item of items) {
        expect(item.availableDelta).toBe(item.onHandDelta - item.reservedDelta);
        expect(item.availableBefore).toBeNull();
        expect(item.availableAfter).toBeNull();
      }
    });
  });

  describe('exact user and membership', () => {
    it('refuses a member id paired with a different user, and a user paired with a different member', async () => {
      await expect(read({}, { userId: otherUserId })).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(
        read({}, { memberId: other.memberId, userId: tenantUserId })
      ).rejects.toMatchObject({ kind: 'forbidden' });
    });

    it('refuses a user that is not a uuid or does not exist', async () => {
      await expect(read({}, { userId: 'user-1' })).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(
        read({}, { userId: '00000000-0000-4000-8000-000000000000' })
      ).rejects.toMatchObject({ kind: 'forbidden' });
    });

    it('refuses an old user once the membership row has moved to another account', async () => {
      await expect(read()).resolves.toBeTruthy();
      await db
        .update(workspaceMembers)
        .set({ userId: otherUserId })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await expect(read()).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(read({}, { userId: otherUserId })).resolves.toBeTruthy();
    });

    it('refuses a member of a workspace that is being deleted', async () => {
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      await expect(read()).rejects.toMatchObject({ kind: 'forbidden' });
    });

    it('refuses a removed member even with the right user', async () => {
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await expect(read({ limit: 1 })).rejects.toMatchObject({ kind: 'forbidden' });
    });
  });

  describe('over HTTP', () => {
    let sessionUserId: string;
    let staleMembership: { memberId: string; workspaceId: string } | null;

    beforeEach(() => {
      sessionUserId = tenantUserId;
      staleMembership = null;
    });

    /** Mounts the real reader behind the real auth and workspace middleware. */
    function buildRoutes() {
      return createInventoryRoutes({
        getSessionUser: async () => ({ id: sessionUserId, name: 'Session User', role: 'user' }),
        findMembership: async (workspaceId) => {
          const member = [tenant, other].find((candidate) => candidate.workspaceId === workspaceId);
          if (staleMembership && staleMembership.workspaceId === workspaceId) {
            return { memberId: staleMembership.memberId, role };
          }
          return member ? { memberId: member.memberId, role } : null;
        },
        readStockHistory: (request) => readStockHistory(db, request),
      });
    }

    const PATH = () => `/api/workspaces/${tenant.workspaceId}/inventory/stock-movements`;
    const expectNoStore = (response: Response) =>
      expect(response.headers.get('cache-control')).toBe('private, no-store');

    it('serves the first page and follows the opaque cursor', async () => {
      const routes = buildRoutes();
      const first = await routes.request(`${PATH()}?limit=4`);
      expect(first.status).toBe(200);
      expectNoStore(first);
      const firstBody = (await first.json()) as StockHistoryResponse;
      expect(firstBody.items).toHaveLength(4);
      const second = await routes.request(`${PATH()}?limit=4&cursor=${firstBody.nextCursor}`);
      const secondBody = (await second.json()) as StockHistoryResponse;
      expect(secondBody.items).toHaveLength(2);
      expect(secondBody.nextCursor).toBeNull();
    });

    it('rejects a tampered, changed-filter or cross-workspace cursor with 422 and no data', async () => {
      const routes = buildRoutes();
      const first = (await (
        await routes.request(`${PATH()}?limit=2`)
      ).json()) as StockHistoryResponse;
      const token = first.nextCursor!;
      const cases = [
        `${PATH()}?limit=2&cursor=${token}x`,
        `${PATH()}?limit=2&cursor=${token}&variantId=${tenant.variantId}`,
        `${PATH()}?limit=2&cursor=${token.slice(0, -2)}`,
      ];
      for (const url of cases) {
        const response = await routes.request(url);
        expect(response.status).toBe(422);
        expectNoStore(response);
        const body = await response.json();
        expect(body.error.fields.cursor).toBe(STOCK_HISTORY_CURSOR_MESSAGE);
        expect(JSON.stringify(body)).not.toMatch(/Opening count|OTHER-TENANT|items/);
      }
    });

    it('answers a token replayed in a workspace the session user does not belong to with 403 and no data', async () => {
      const routes = buildRoutes();
      const first = (await (
        await routes.request(`${PATH()}?limit=2`)
      ).json()) as StockHistoryResponse;
      const response = await routes.request(
        `/api/workspaces/${other.workspaceId}/inventory/stock-movements?limit=2&cursor=${first.nextCursor}`
      );
      expect(response.status).toBe(403);
      expectNoStore(response);
      expect(JSON.stringify(await response.json())).not.toMatch(/OTHER-TENANT|items/);
    });

    it('answers 401, 404, 403 and 422 as private and uncacheable', async () => {
      const routes = buildRoutes();
      const stranger = await routes.request(
        '/api/workspaces/00000000-0000-4000-8000-000000000000/inventory/stock-movements'
      );
      expect(stranger.status).toBe(404);
      expectNoStore(stranger);
      const invalid = await routes.request(`${PATH()}?limit=0`);
      expect(invalid.status).toBe(422);
      expectNoStore(invalid);

      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      const removed = await routes.request(PATH());
      expect(removed.status).toBe(403);
      expectNoStore(removed);

      const anonymous = createInventoryRoutes({
        getSessionUser: async () => null,
        findMembership: async () => null,
        readStockHistory: (request) => readStockHistory(db, request),
      });
      const unauthenticated = await anonymous.request(PATH());
      expect(unauthenticated.status).toBe(401);
      expectNoStore(unauthenticated);
    });

    it('uses the session user: another account cannot ride on this membership', async () => {
      sessionUserId = otherUserId;
      staleMembership = { workspaceId: tenant.workspaceId, memberId: tenant.memberId };
      const response = await buildRoutes().request(PATH());
      expect(response.status).toBe(403);
      expectNoStore(response);
      expect(JSON.stringify(await response.json())).not.toMatch(/Opening count|items/);
    });

    it('refuses a stale membership: the middleware still sees it but the database does not', async () => {
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      staleMembership = { workspaceId: tenant.workspaceId, memberId: tenant.memberId };
      const response = await buildRoutes().request(PATH());
      expect(response.status).toBe(403);
    });
  });
});
