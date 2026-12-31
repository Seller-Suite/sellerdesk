import { randomUUID } from 'node:crypto';

import { WorkspaceRole, permissionsForRole, type Permission } from '@repo/contracts';
import {
  orderItems,
  orders,
  productVariants,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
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
import { addCatalogMember } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

type Request = {
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  orderId: string;
};
type Step = (db: Database, request: Request) => Promise<unknown>;

/** Every lifecycle service that re-checks its actor inside its own transaction, each called the way its route calls it. */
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

describe('lifecycle services re-check their actor in the transaction (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });

  /** A fresh workspace with an acting member, a customer and stock; every test owns its tenant, so none shares a row with another. */
  function newTenant(): Promise<OrderTenant> {
    return orderTenant(db);
  }

  /** The request a route would build for the tenant's acting member. */
  function requestFor(
    tenant: OrderTenant,
    orderId: string,
    overrides: Partial<Request> = {}
  ): Request {
    return {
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

  /** The stored state of an order and the stock it holds, to prove a refused actor changed nothing. */
  async function snapshot(tenant: OrderTenant, orderId: string) {
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    const [variant] = await db
      .select({ onHand: productVariants.onHand, reserved: productVariants.reserved })
      .from(productVariants)
      .where(eq(productVariants.id, tenant.variantId));
    const ledger = await db
      .select({ id: stockMovements.id })
      .from(stockMovements)
      .where(eq(stockMovements.workspaceId, tenant.workspaceId));
    return {
      status: order!.status,
      version: order!.version,
      fulfilmentStatus: order!.fulfilmentStatus,
      returnStatus: order!.returnStatus,
      onHand: variant!.onHand,
      reserved: variant!.reserved,
      movements: ledger.length,
    };
  }

  /** How a call settled: the kind of its refusal, `allowed` when it succeeded, or `fault:` and its message when it failed closed on stored data. */
  async function refusalKind(promise: Promise<unknown>): Promise<string> {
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
    it('lets an active member of an active workspace reach the order, and finds a missing one not-found', async () => {
      const tenant = await newTenant();

      expect(await refusalKind(step(db, requestFor(tenant, randomUUID())))).toBe('not_found');
    });

    it('refuses a removed member before reading anything, even for an order that does not exist', async () => {
      const tenant = await newTenant();
      const orderId = await placeOrder(tenant);
      const before = await snapshot(tenant, orderId);
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));

      expect(await refusalKind(step(db, requestFor(tenant, orderId)))).toBe('forbidden');
      expect(await refusalKind(step(db, requestFor(tenant, randomUUID())))).toBe('forbidden');
      expect(await snapshot(tenant, orderId)).toEqual(before);
    });

    it('refuses a member of another workspace, as the actor and paired with the other workspace id', async () => {
      const tenant = await newTenant();
      const other = await newTenant();
      const orderId = await placeOrder(tenant);
      const before = await snapshot(tenant, orderId);

      expect(
        await refusalKind(step(db, requestFor(tenant, orderId, { memberId: other.memberId })))
      ).toBe('forbidden');
      expect(
        await refusalKind(step(db, requestFor(tenant, orderId, { workspaceId: other.workspaceId })))
      ).toBe('forbidden');
      expect(await snapshot(tenant, orderId)).toEqual(before);
    });

    it('refuses once the workspace is no longer active', async () => {
      const tenant = await newTenant();
      const orderId = await placeOrder(tenant);
      const before = await snapshot(tenant, orderId);
      await db
        .update(workspaces)
        .set({ status: 'deleting' })
        .where(eq(workspaces.id, tenant.workspaceId));

      expect(await refusalKind(step(db, requestFor(tenant, orderId)))).toBe('forbidden');
      expect(await snapshot(tenant, orderId)).toEqual(before);
    });

    it('refuses malformed actor ids without a database error', async () => {
      const tenant = await newTenant();
      const orderId = await placeOrder(tenant);

      expect(
        await refusalKind(step(db, requestFor(tenant, orderId, { memberId: 'not-a-uuid' })))
      ).toBe('forbidden');
      expect(
        await refusalKind(step(db, requestFor(tenant, orderId, { workspaceId: 'not-a-uuid' })))
      ).toBe('forbidden');
    });

    it('lets a request claim less than the stored role grants, never more', async () => {
      const tenant = await newTenant();
      const orderId = await placeOrder(tenant);
      const before = await snapshot(tenant, orderId);

      expect(await refusalKind(step(db, requestFor(tenant, orderId, { permissions: [] })))).toBe(
        'forbidden'
      );
      expect(
        await refusalKind(
          step(db, requestFor(tenant, orderId, { permissions: ['orders.read'] as const }))
        )
      ).toBe('forbidden');
      expect(await snapshot(tenant, orderId)).toEqual(before);
    });

    it('waits for an in-flight member removal, then refuses and changes nothing', async () => {
      const tenant = await newTenant();
      const orderId = await placeOrder(tenant);
      const before = await snapshot(tenant, orderId);
      const removal = holdTransaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, tenant.memberId));
      });
      let outcome: Promise<string> | undefined;
      try {
        await removal.ready;
        outcome = refusalKind(step(db, requestFor(tenant, orderId)));
        await waitForBlockedSessions(1);
      } finally {
        removal.release();
        await removal.finished.catch(() => undefined);
      }

      expect(await outcome).toBe('forbidden');
      expect(await snapshot(tenant, orderId)).toEqual(before);
    });

    it('waits for an in-flight role change and then acts on the role that was stored', async () => {
      const tenant = await newTenant();
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      const demotion = holdTransaction(async (tx) => {
        await tx
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, admin.memberId));
      });
      let outcome: Promise<string> | undefined;
      try {
        await demotion.ready;
        outcome = refusalKind(
          step(
            db,
            requestFor(tenant, randomUUID(), {
              memberId: admin.memberId,
              permissions: permissionsForRole(WorkspaceRole.ADMIN),
            })
          )
        );
        await waitForBlockedSessions(1);
      } finally {
        demotion.release();
        await demotion.finished.catch(() => undefined);
      }

      // Every workspace role holds orders.create, so the demoted member is still let through; what matters
      // is that the step waited for the change and read the committed role instead of a stale snapshot.
      expect(await outcome).toBe('not_found');
    });

    it('holds a concurrent demotion and removal back until the step has finished', async () => {
      const tenant = await newTenant();
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      const orderId = await placeOrder(tenant);
      const orderLock = holdTransaction(async (tx) => {
        await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).for('update');
      });
      let demotionDone = false;
      let removalDone = false;
      let stepOutcome: Promise<string> | undefined;
      let demoting: Promise<unknown> | undefined;
      let removing: Promise<unknown> | undefined;
      try {
        await orderLock.ready;
        stepOutcome = refusalKind(
          step(
            db,
            requestFor(tenant, orderId, {
              memberId: admin.memberId,
              permissions: permissionsForRole(WorkspaceRole.ADMIN),
            })
          )
        );
        await waitForBlockedSessions(1);
        demoting = db
          .update(workspaceMembers)
          .set({ role: WorkspaceRole.AGENT })
          .where(eq(workspaceMembers.id, admin.memberId))
          .then(() => {
            demotionDone = true;
          });
        removing = db
          .update(workspaceMembers)
          .set({ removedAt: new Date() })
          .where(eq(workspaceMembers.id, admin.memberId))
          .then(() => {
            removalDone = true;
          });
        await waitForBlockedSessions(3);
        expect(demotionDone).toBe(false);
        expect(removalDone).toBe(false);
      } finally {
        orderLock.release();
        await orderLock.finished.catch(() => undefined);
      }

      await stepOutcome;
      await Promise.all([demoting, removing]);
      expect(demotionDone && removalDone).toBe(true);
      const [member] = await db
        .select({ removedAt: workspaceMembers.removedAt, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.id, admin.memberId));
      expect(member!.removedAt).not.toBeNull();
      expect(
        await refusalKind(step(db, requestFor(tenant, orderId, { memberId: admin.memberId })))
      ).toBe('forbidden');
    });
  });
});
