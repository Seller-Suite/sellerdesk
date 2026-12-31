import { randomUUID } from 'node:crypto';

import {
  WorkspaceRole,
  WorkspaceStatus,
  permissionsForRole,
  type Permission,
} from '@repo/contracts';
import {
  customers,
  orderItems,
  orders,
  users,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { receive } from '../../src/modules/inbox/messages';
import { OrderReadAccessError, getOrder, listOrders } from '../../src/modules/orders/readOrders';
import { OrderRequestError } from '../../src/modules/orders/errors';
import { buildOrder, createOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';
import { holdTransaction, waitForBlockedSessions } from '../utils/transactionHolders';

const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const ORDERS_ONLY: Permission[] = ['orders.read'];
const CUSTOMER_NAME = 'Unique ReadActor Customer';
const SEARCH_TEXT = 'readactor';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

describe('order list and detail reads bound to the live actor (real Postgres)', () => {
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
    await db
      .update(customers)
      .set({ displayName: CUSTOMER_NAME, phoneE164: '+12025550177' })
      .where(eq(customers.id, tenant.customerId));
  });

  const actorOf = (target: OrderTenant = tenant) => ({
    userId: target.userId,
    memberId: target.memberId,
  });

  /** Reads one page as the actor, with the permissions the request claims. */
  const list = (
    permissions: readonly Permission[] = AGENT,
    target: OrderTenant = tenant,
    extra: { cursor?: string; searchText?: string; limit?: number } = {}
  ) =>
    listOrders(db, {
      workspaceId: target.workspaceId,
      permissions,
      actor: actorOf(target),
      query: { limit: extra.limit ?? 30, ...(extra.cursor ? { cursor: extra.cursor } : {}) },
      ...(extra.searchText ? { search: { text: extra.searchText, ...actorOf(target) } } : {}),
    });

  const detail = (
    orderId: string,
    permissions: readonly Permission[] = AGENT,
    target: OrderTenant = tenant
  ) =>
    getOrder(db, {
      workspaceId: target.workspaceId,
      permissions,
      actor: actorOf(target),
      orderId,
    });

  /** Receives a real customer message and creates an order already linked to its conversation (the link is immutable afterwards). */
  async function createLinkedOrder() {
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
    const built = buildOrder(tenant);
    const order = await db.transaction(async (tx) => {
      const rows = await tx.execute<{ allocate_order_sequence: number }>(
        sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
      );
      const [row] = await tx
        .insert(orders)
        .values({
          ...built.order,
          conversationId: receipt.conversationId,
          orderSequence: rows[0]!.allocate_order_sequence,
        })
        .returning();
      await tx.insert(orderItems).values(built.items(row!.id));
      return row!;
    });
    return { order, conversationId: receipt.conversationId };
  }

  async function addUser() {
    const token = randomUUID().replaceAll('-', '').slice(0, 16);
    const [user] = await db
      .insert(users)
      .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
      .returning();
    return user!.id;
  }

  type Writer = Pick<Tx, 'update'>;
  /** Each membership or workspace change, applied through the database or through an open transaction. */
  const removeMember = (writer: Writer = db) =>
    writer
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
  const rebindMember = async (writer: Writer = db) => {
    const otherUserId = await addUser();
    return writer
      .update(workspaceMembers)
      .set({ userId: otherUserId })
      .where(eq(workspaceMembers.id, tenant.memberId));
  };
  const suspendWorkspace = (writer: Writer = db) =>
    writer
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, tenant.workspaceId));

  const reads: [string, () => Promise<unknown>][] = [
    ['list', () => list()],
    ['search', () => list(AGENT, tenant, { searchText: SEARCH_TEXT })],
    ['detail', async () => detail((await createOrder(db, tenant)).order.id)],
  ];

  describe.each(reads)('the %s read', (_name, read) => {
    it('serves the bound member of an active workspace', async () => {
      await expect(read()).resolves.toBeDefined();
    });

    it.each([
      ['a removed member', removeMember],
      ['a member rebound to another account', rebindMember],
      ['a workspace that is no longer active', suspendWorkspace],
    ])('refuses %s as workspace_not_found', async (_label, change) => {
      const fixture = await read();
      expect(fixture).toBeDefined();
      await change();
      await expect(read()).rejects.toMatchObject({
        name: 'OrderReadAccessError',
        kind: 'workspace_not_found',
      });
    });
  });

  describe('identity binding', () => {
    it('refuses another tenant, another account, and ids that are not UUIDs', async () => {
      const { order } = await createOrder(db, tenant);
      await expect(
        listOrders(db, {
          workspaceId: other.workspaceId,
          permissions: AGENT,
          actor: actorOf(tenant),
          query: { limit: 30 },
        })
      ).rejects.toBeInstanceOf(OrderReadAccessError);
      await expect(
        getOrder(db, {
          workspaceId: tenant.workspaceId,
          permissions: AGENT,
          actor: { userId: await addUser(), memberId: tenant.memberId },
          orderId: order.id,
        })
      ).rejects.toMatchObject({ kind: 'workspace_not_found' });
      await expect(
        getOrder(db, {
          workspaceId: tenant.workspaceId,
          permissions: AGENT,
          actor: { userId: 'user', memberId: tenant.memberId },
          orderId: order.id,
        })
      ).rejects.toMatchObject({ kind: 'workspace_not_found' });
      await expect(
        listOrders(db, {
          workspaceId: 'workspace',
          permissions: AGENT,
          actor: actorOf(tenant),
          query: { limit: 30 },
        })
      ).rejects.toMatchObject({ kind: 'workspace_not_found' });
    });

    it("never returns another tenant's orders to a valid actor, and answers null for its id", async () => {
      const mine = await createOrder(db, tenant);
      const theirs = await createOrder(db, other);
      const page = await list();
      expect(page.items.map((item) => item.id)).toEqual([mine.order.id]);
      await expect(detail(theirs.order.id)).resolves.toBeNull();
      await db
        .update(customers)
        .set({ displayName: 'Elsewhere Only Customer' })
        .where(eq(customers.id, other.customerId));
      const searched = await list(AGENT, tenant, { searchText: 'elsewhere only' });
      expect(searched.items).toEqual([]);
    });

    it('refuses a claim without orders.read, whatever the current role grants', async () => {
      await createOrder(db, tenant);
      await expect(list([])).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(list(['inbox.read'])).rejects.toMatchObject({ kind: 'forbidden' });
      await expect(
        detail((await createOrder(db, tenant)).order.id, ['inbox.read'])
      ).rejects.toMatchObject({ kind: 'forbidden' });
    });

    it('reads in one read-only repeatable-read snapshot, once per call', async () => {
      const { order } = await createOrder(db, tenant);
      const spy = jest.spyOn(db, 'transaction');
      try {
        await list();
        await detail(order.id);
        expect(spy).toHaveBeenCalledTimes(2);
        for (const call of spy.mock.calls) {
          expect(call[1]).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
        }
      } finally {
        spy.mockRestore();
      }
    });

    it('refuses, before reading any order data, with one statement for the actor check', async () => {
      await createOrder(db, tenant);
      await suspendWorkspace();
      const selects: number[] = [];
      const original = db.transaction.bind(db) as Database['transaction'];
      const spy = jest.spyOn(db, 'transaction').mockImplementation(((
        work: Parameters<Database['transaction']>[0],
        config: Parameters<Database['transaction']>[1]
      ) =>
        original((tx) => {
          const select = tx.select.bind(tx);
          let count = 0;
          jest.spyOn(tx, 'select').mockImplementation(((...args: Parameters<typeof tx.select>) => {
            count += 1;
            selects[0] = count;
            return select(...args);
          }) as typeof tx.select);
          return work(tx);
        }, config)) as Database['transaction']);
      try {
        await expect(list()).rejects.toBeInstanceOf(OrderReadAccessError);
        expect(selects).toEqual([1]);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy.mock.calls[0]![1]).toEqual({
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        });
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('inbox.read is intersected before restricted customer data', () => {
    it('hides the linked conversation in list and detail without inbox.read, and shows it with it', async () => {
      const { order, conversationId } = await createLinkedOrder();
      const withInbox = await list(AGENT);
      expect(withInbox.items[0]!.conversationId).toBe(conversationId);
      expect((await detail(order.id, AGENT))!.conversationId).toBe(conversationId);
      const without = await list(ORDERS_ONLY);
      expect(without.items[0]!.conversationId).toBeNull();
      expect((await detail(order.id, ORDERS_ONLY))!.conversationId).toBeNull();
    });

    it('searches customer name and phone only with inbox.read, but order numbers either way', async () => {
      const { order } = await createOrder(db, tenant);
      const byName = await list(AGENT, tenant, { searchText: SEARCH_TEXT });
      expect(byName.items.map((item) => item.id)).toEqual([order.id]);
      const byPhone = await list(AGENT, tenant, { searchText: '2025550177' });
      expect(byPhone.items.map((item) => item.id)).toEqual([order.id]);
      expect((await list(ORDERS_ONLY, tenant, { searchText: SEARCH_TEXT })).items).toEqual([]);
      expect((await list(ORDERS_ONLY, tenant, { searchText: '2025550177' })).items).toEqual([]);
      const byNumber = await list(ORDERS_ONLY, tenant, { searchText: order.orderNumber! });
      expect(byNumber.items.map((item) => item.id)).toEqual([order.id]);
    });

    it('binds a search cursor to the current role, not to what the request claimed', async () => {
      await createOrder(db, tenant);
      await createOrder(db, tenant);
      await createOrder(db, tenant);
      const text = SEARCH_TEXT;
      const first = await list(AGENT, tenant, { searchText: text, limit: 1 });
      expect(first.nextCursor).not.toBeNull();
      // A stale claim of admin-only permissions narrows to the agent's current role, so the same cursor is valid.
      const staleAdmin = [...AGENT, 'members.manage', 'products.write'] as Permission[];
      await expect(
        list(staleAdmin, tenant, { searchText: text, limit: 1, cursor: first.nextCursor! })
      ).resolves.toMatchObject({ items: [expect.anything()] });
      // A caller with fewer effective permissions cannot continue another permission set's cursor.
      await expect(
        list(ORDERS_ONLY, tenant, { searchText: text, limit: 1, cursor: first.nextCursor! })
      ).rejects.toBeInstanceOf(OrderRequestError);
    });

    it('does not let a cursor from one member continue for another member of the workspace', async () => {
      await createOrder(db, tenant);
      await createOrder(db, tenant);
      const first = await list(AGENT, tenant, { searchText: SEARCH_TEXT, limit: 1 });
      const [member2] = await db
        .insert(workspaceMembers)
        .values({
          workspaceId: tenant.workspaceId,
          displayName: 'Second',
          role: WorkspaceRole.AGENT,
          userId: await addUser(),
          joinedAt: new Date(0),
        })
        .returning();
      await expect(
        listOrders(db, {
          workspaceId: tenant.workspaceId,
          permissions: AGENT,
          actor: { userId: member2!.userId!, memberId: member2!.id },
          query: { limit: 1, cursor: first.nextCursor! },
          search: { text: SEARCH_TEXT, userId: member2!.userId!, memberId: member2!.id },
        })
      ).rejects.toMatchObject({ kind: 'validation_failed' });
    });

    it('checks the cursor only after the actor, so an unauthorised caller learns nothing about it', async () => {
      await removeMember();
      await expect(list(AGENT, tenant, { cursor: 'not-a-cursor' })).rejects.toMatchObject({
        kind: 'workspace_not_found',
      });
    });
  });

  describe('interleaved with concurrent changes', () => {
    it.each([
      ['removal', removeMember],
      ['rebinding', rebindMember],
      ['suspension of the workspace', suspendWorkspace],
    ])(
      'does not wait for an uncommitted %s, then refuses once it commits',
      async (_label, change) => {
        await createOrder(db, tenant);
        // The change sits in an open transaction elsewhere; the reader sees only committed state and is not blocked.
        const pending = holdTransaction(db, async (tx) => {
          await change(tx);
        });
        await pending.ready;
        try {
          await expect(list()).resolves.toMatchObject({ items: [expect.anything()] });
        } finally {
          pending.release();
          await pending.finished;
        }
        await expect(list()).rejects.toMatchObject({ kind: 'workspace_not_found' });
      }
    );

    it('keeps the actor check, the page, the lines and the ledger on one snapshot while changes commit', async () => {
      const { order } = await createOrder(db, tenant, [{ quantity: 2 }]);
      // Hold the order lines so the reader proves the actor and reads the page, then waits at the lines query.
      const holdLines = holdTransaction(db, async (tx) => {
        await tx.execute(sql`lock table order_items in access exclusive mode`);
      });
      await holdLines.ready;
      const reading = list();
      await waitForBlockedSessions(db, 1);
      // While it waits, the member is removed, the workspace is suspended and the order changes, all committed.
      await removeMember();
      await suspendWorkspace();
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, order.id));
      holdLines.release();
      await holdLines.finished;
      const page = await reading;
      // The whole read describes the world as it was when the actor was proven: authorised, status unchanged, lines present.
      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        id: order.id,
        status: 'new',
        lineCount: 1,
        unitCount: 2,
      });
      // A read started after the commits is refused.
      await expect(list()).rejects.toMatchObject({ kind: 'workspace_not_found' });
    });

    it('does the same for the detail read, which never shows a mix of before and after', async () => {
      const { order } = await createOrder(db, tenant, [{ quantity: 3 }]);
      const holdLines = holdTransaction(db, async (tx) => {
        await tx.execute(sql`lock table order_items in access exclusive mode`);
      });
      await holdLines.ready;
      const reading = detail(order.id);
      await waitForBlockedSessions(db, 1);
      await rebindMember();
      await db.update(orders).set({ status: 'confirmed' }).where(eq(orders.id, order.id));
      holdLines.release();
      await holdLines.finished;
      const found = await reading;
      expect(found).toMatchObject({ id: order.id, status: 'new' });
      expect(found!.items).toHaveLength(1);
      await expect(detail(order.id)).rejects.toMatchObject({ kind: 'workspace_not_found' });
    });
  });
});
