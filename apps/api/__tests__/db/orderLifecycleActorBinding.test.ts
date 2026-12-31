import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import { orderItems, orders, workspaceMembers, workspaces, type Database } from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { cancelOrder } from '../../src/modules/orders/cancelOrder';
import { confirmOrder } from '../../src/modules/orders/confirmOrder';
import { OrderRequestError } from '../../src/modules/orders/errors';
import {
  deliverOrder,
  packOrder,
  processOrder,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
} from '../../src/modules/orders/fulfilOrder';
import { restockReturn } from '../../src/modules/orders/restockReturn';
import {
  approveReturn,
  closeReturn,
  receiveReturn,
  rejectReturn,
  requestReturn,
} from '../../src/modules/orders/returnOrder';
import { buildOrder, orderTenant, type OrderTenant } from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Request = {
  userId?: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};
type Step = (db: Database, request: Request) => Promise<unknown>;

/** Every lifecycle service, each called the way its route calls it. */
const LIFECYCLE_STEPS: readonly (readonly [string, Step])[] = [
  ['confirmOrder', (db, request) => confirmOrder(db, request)],
  ['cancelOrder', (db, request) => cancelOrder(db, request)],
  ['processOrder', (db, request) => processOrder(db, request)],
  ['packOrder', (db, request) => packOrder(db, { ...request, expectedVersion: 1 })],
  ['unpackOrder', (db, request) => unpackOrder(db, { ...request, expectedVersion: 1 })],
  ['shipOrder', (db, request) => shipOrder(db, request)],
  ['deliverOrder', (db, request) => deliverOrder(db, request)],
  ['returnOrderToOrigin', (db, request) => returnOrderToOrigin(db, request)],
  ['requestReturn', (db, request) => requestReturn(db, request)],
  ['approveReturn', (db, request) => approveReturn(db, request)],
  ['rejectReturn', (db, request) => rejectReturn(db, request)],
  ['receiveReturn', (db, request) => receiveReturn(db, request)],
  ['closeReturn', (db, request) => closeReturn(db, request)],
  [
    'restockReturn',
    (db, request) =>
      restockReturn(db, { ...request, lines: [{ orderItemId: randomUUID(), quantity: 1 }] }),
  ],
];

const AGENT = permissionsForRole(WorkspaceRole.AGENT);

describe('lifecycle actor binding: session account and ordered workspace/member locks (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });

  /** The request a route would build for the tenant's acting member and its session account. */
  function requestFor(
    tenant: OrderTenant,
    orderId: string,
    overrides: Partial<Request> = {}
  ): Request {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: AGENT,
      orderId,
      ...overrides,
    };
  }

  /** Inserts a new order for the tenant, so a step has something real to lock if the actor is let through. */
  async function placeOrder(tenant: OrderTenant): Promise<string> {
    const built = buildOrder(tenant, [{ quantity: 2 }]);
    return db.transaction(async (tx) => {
      const rows = await tx.execute<{ allocate_order_sequence: number }>(
        sql`select allocate_order_sequence(${tenant.workspaceId}::uuid)`
      );
      const [order] = await tx
        .insert(orders)
        .values({ ...built.order, orderSequence: rows[0]!.allocate_order_sequence })
        .returning();
      await tx.insert(orderItems).values(built.items(order!.id));
      return order!.id;
    });
  }

  /** How a call settled: its refusal kind, `allowed`, or `fault:` and its message. */
  async function outcomeOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof OrderRequestError) return error.kind;
      return `fault:${error instanceof Error ? error.message : String(error)}`;
    }
    return 'allowed';
  }

  /** Resolves once at least `count` sessions of this database are blocked waiting for a lock. */
  async function waitForBlockedSessions(count: number) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const rows = await db.execute<{ blocked: number }>(
        sql`select count(*)::int as blocked from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
      );
      if (rows[0]!.blocked >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Fewer than ${count} sessions became blocked on a lock.`);
  }

  /** Runs `work` in a transaction that stays open until `release` is called; `ready` resolves once `work` is done. */
  function holdTransaction(
    work: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<void>
  ) {
    let release!: () => void;
    let signalReady!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ready = new Promise<void>((resolve) => (signalReady = resolve));
    const finished = db.transaction(async (tx) => {
      await work(tx);
      signalReady();
      await gate;
    });
    return { ready, release, finished };
  }

  describe.each(LIFECYCLE_STEPS)('%s', (_name, step) => {
    it('accepts the account the member row belongs to', async () => {
      const tenant = await orderTenant(db);

      expect(await outcomeOf(step(db, requestFor(tenant, randomUUID())))).toBe('not_found');
    });

    it('refuses a member row that now belongs to another account, and changes nothing', async () => {
      const tenant = await orderTenant(db);
      const other = await orderTenant(db);
      const orderId = await placeOrder(tenant);
      await db
        .update(workspaceMembers)
        .set({ userId: other.userId })
        .where(eq(workspaceMembers.id, tenant.memberId));

      expect(await outcomeOf(step(db, requestFor(tenant, orderId)))).toBe('forbidden');
      expect(await outcomeOf(step(db, requestFor(tenant, randomUUID())))).toBe('forbidden');
      const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(order).toMatchObject({ status: 'new', version: 1 });
    });

    it('refuses another real account paired with the right member, and a malformed account id', async () => {
      const tenant = await orderTenant(db);
      const other = await orderTenant(db);

      expect(
        await outcomeOf(step(db, requestFor(tenant, randomUUID(), { userId: other.userId })))
      ).toBe('forbidden');
      expect(
        await outcomeOf(step(db, requestFor(tenant, randomUUID(), { userId: 'not-a-uuid' })))
      ).toBe('forbidden');
    });

    it('still accepts a request that carries no account id, so callers not yet updated keep working', async () => {
      const tenant = await orderTenant(db);

      expect(
        await outcomeOf(step(db, requestFor(tenant, randomUUID(), { userId: undefined })))
      ).toBe('not_found');
    });

    it('waits for an in-flight workspace deactivation, then refuses and changes nothing', async () => {
      const tenant = await orderTenant(db);
      const orderId = await placeOrder(tenant);
      const deactivation = holdTransaction(async (tx) => {
        await tx
          .update(workspaces)
          .set({ status: 'deleting' })
          .where(eq(workspaces.id, tenant.workspaceId));
      });
      let outcome: Promise<string> | undefined;
      try {
        await deactivation.ready;
        outcome = outcomeOf(step(db, requestFor(tenant, orderId)));
        await waitForBlockedSessions(1);
      } finally {
        deactivation.release();
        await deactivation.finished.catch(() => undefined);
      }

      expect(await outcome).toBe('forbidden');
      const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
      expect(order).toMatchObject({ status: 'new', version: 1 });
    });

    it('holds a concurrent workspace deactivation back until the step has finished', async () => {
      const tenant = await orderTenant(db);
      const orderId = await placeOrder(tenant);
      const orderLock = holdTransaction(async (tx) => {
        await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).for('update');
      });
      let deactivationDone = false;
      let stepOutcome: Promise<string> | undefined;
      let deactivating: Promise<unknown> | undefined;
      try {
        await orderLock.ready;
        stepOutcome = outcomeOf(step(db, requestFor(tenant, orderId)));
        await waitForBlockedSessions(1);
        deactivating = db
          .update(workspaces)
          .set({ status: 'deleting' })
          .where(eq(workspaces.id, tenant.workspaceId))
          .then(() => {
            deactivationDone = true;
          });
        await waitForBlockedSessions(2);
        expect(deactivationDone).toBe(false);
      } finally {
        orderLock.release();
        await orderLock.finished.catch(() => undefined);
      }

      await stepOutcome;
      await deactivating;
      expect(deactivationDone).toBe(true);
      expect(await outcomeOf(step(db, requestFor(tenant, orderId)))).toBe('forbidden');
    });

    it('never deadlocks with a workspace deactivation and a member removal started together', async () => {
      const tenant = await orderTenant(db);
      const orderId = await placeOrder(tenant);

      const settled = await Promise.all([
        outcomeOf(step(db, requestFor(tenant, orderId))),
        db
          .update(workspaces)
          .set({ status: 'deleting' })
          .where(eq(workspaces.id, tenant.workspaceId))
          .then(() => 'done')
          .catch((error: unknown) => `fault:${String(error)}`),
        db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, tenant.memberId))
          .then(() => 'done')
          .catch((error: unknown) => `fault:${String(error)}`),
      ]);

      expect(settled.some((outcome) => outcome.includes('deadlock'))).toBe(false);
      expect(settled[1]).toBe('done');
      expect(settled[2]).toBe('done');
    });
  });
});
