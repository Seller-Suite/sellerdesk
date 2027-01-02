import { fixturePaymentHistoryActor } from '../utils/paymentHistoryActorFixture';
import { randomUUID } from 'node:crypto';

import {
  API_ERROR_CODES,
  WorkspaceRole,
  WorkspaceStatus,
  paymentHistoryResponseSchema,
} from '@repo/contracts';
import { orderPaymentEntries, workspaceMembers, workspaces, type Database } from '@repo/database';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';

import { ApiError } from '../../../../packages/api-client/src/errors';
import { getPaymentHistory } from '../../../../packages/api-client/src/paymentHistory';
import { createApp } from '../../src/app';
import { createOrderPaymentRoutes } from '../../src/modules/orderPayments';
import { readPaymentHistory } from '../../src/modules/orderPayments/readPaymentHistory';
import { recordLedgerEntry } from '../../src/modules/orderPayments/recordLedgerEntry';
import {
  HARNESS_SESSION_COOKIE,
  createClientHarness,
  snapshotWorld,
  type ClientHarness,
} from '../utils/apiClientHarness';
import {
  createOrder,
  fakeRequestHash,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { addCatalogMember, type CatalogActor } from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const TIE_LOW_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TIE_HIGH_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BASE_TIME = new Date('2026-12-01T10:00:00.000Z');
const ITEM_KEYS = ['amountMinor', 'id', 'kind', 'method', 'recordedAt', 'recordedByMemberId'];

describe('payment history actor safety over HTTP, the typed client and the service (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let harness: ClientHarness;
  let tenant: OrderTenant;
  let admin: CatalogActor;
  let other: OrderTenant;
  let orderId: string;
  let siblingOrderId: string;
  let otherOrderId: string;
  /** Entry ids in the order the history must return them: newest first, a tie broken by the larger id. */
  let expectedIds: string[];

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    harness = createClientHarness(db, { orders: false, catalog: false, stock: false });
    tenant = await orderTenant(db);
    admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
    other = await orderTenant(db);
    orderId = (await createOrder(db, tenant)).order.id;
    siblingOrderId = (await createOrder(db, tenant)).order.id;
    otherOrderId = (await createOrder(db, other)).order.id;

    // Chronological inserts keep the ledger triggers satisfied; two entries share one millisecond.
    await seedEntry(tenant, orderId, 'payment', 1000, at(0));
    await seedEntry(tenant, orderId, 'payment', 2000, at(1000), TIE_LOW_ID);
    await seedEntry(tenant, orderId, 'payment', 3000, at(1000), TIE_HIGH_ID);
    const refundId = await seedEntry(tenant, orderId, 'refund', 500, at(2000));
    const lastId = await seedEntry(tenant, orderId, 'payment', 100, at(3000));
    expectedIds = [lastId, refundId, TIE_HIGH_ID, TIE_LOW_ID, await oldestEntryId()];
    await seedEntry(tenant, siblingOrderId, 'payment', 700, at(500));
    await seedEntry(other, otherOrderId, 'payment', 900, at(500));
  });

  /** A time a number of milliseconds after the fixed base. */
  function at(offsetMs: number) {
    return new Date(BASE_TIME.getTime() + offsetMs);
  }

  /** Inserts one ledger entry, with free-text evidence the history must never show, and returns its id. */
  async function seedEntry(
    owner: OrderTenant,
    entryOrderId: string,
    kind: 'payment' | 'refund',
    amountMinor: number,
    recordedAt: Date,
    id?: string
  ) {
    const [row] = await db
      .insert(orderPaymentEntries)
      .values({
        ...(id ? { id } : {}),
        workspaceId: owner.workspaceId,
        orderId: entryOrderId,
        kind,
        amountMinor,
        method: 'upi',
        reference: 'TEST-ONLY-REFERENCE-' + randomUUID(),
        recordedByMemberId: owner.memberId,
        idempotencyKey: 'seed-' + randomUUID(),
        requestHash: fakeRequestHash(),
        recordedAt,
      })
      .returning({ id: orderPaymentEntries.id });
    return row!.id;
  }

  /** The id of the order's oldest entry, the only one seeded without a fixed id. */
  async function oldestEntryId() {
    const [row] = await db
      .select({ id: orderPaymentEntries.id })
      .from(orderPaymentEntries)
      .where(
        and(eq(orderPaymentEntries.orderId, orderId), eq(orderPaymentEntries.amountMinor, 1000))
      );
    return row!.id;
  }

  /** Sends a raw history read through the composed app as one actor, or as nobody. */
  function read(
    actor: CatalogActor | null,
    target: { orderId?: string; workspaceId?: string; query?: string } = {}
  ) {
    return harness.app.request(
      `/api/workspaces/${target.workspaceId ?? tenant.workspaceId}/orders/${target.orderId ?? orderId}/payment-history${target.query ?? ''}`,
      { headers: actor ? { cookie: `${HARNESS_SESSION_COOKIE}=${actor.userId}` } : {} }
    );
  }

  /** Builds an app whose membership lookup is frozen, as if the request passed it just before the database changed. */
  function appWithFrozenMembership(membership: { memberId: string; role: WorkspaceRole }) {
    return createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
      orderPaymentRoutes: createOrderPaymentRoutes({
        getSessionUser: async (headers) => {
          const userId = headers.get('x-test-user');
          return userId ? { id: userId, name: 'TEST-ONLY Member', role: 'user' } : null;
        },
        findMembership: async () => membership,
        recordLedgerEntry: (request) => recordLedgerEntry(db, request),
        readPaymentHistory: (request) => readPaymentHistory(db, request),
        captureHistoryActor: fixturePaymentHistoryActor(db, async (headers) => {
          const id = headers.get('x-test-user');
          return id ? { id, name: 'TEST-ONLY Member', role: 'user' } : null;
        }),
        writesEnabled: false,
      }),
    });
  }

  /** The service request the route would send for the tenant's agent. */
  function serviceRequest(overrides: Record<string, unknown> = {}) {
    return {
      userId: tenant.userId,
      workspaceId: tenant.workspaceId,
      memberId: tenant.memberId,
      permissions: ['orders.read'] as const,
      orderId,
      query: { limit: 25 },
      ...overrides,
    };
  }

  /** An expected-refusal check on a typed client call: status, and optional code, after it throws an ApiError. */
  async function expectApiError(work: Promise<unknown>, status: number, code?: string) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, ...(code ? { code } : {}) });
  }

  it('pages a tied-timestamp history newest first through the typed client without a gap or a repeat, showing only the private projection and writing nothing', async () => {
    const before = await snapshotWorld(db);
    const { client, requests } = harness.clientFor(tenant);
    const scope = { workspaceId: tenant.workspaceId, orderId };

    for (const limit of [1, 2, 3, 25]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await getPaymentHistory(client, scope, { limit, cursor });
        expect(page.items.length).toBeLessThanOrEqual(limit);
        for (const item of page.items) {
          expect(Object.keys(item).sort()).toEqual(ITEM_KEYS);
          expect(item.recordedByMemberId).toBe(tenant.memberId);
        }
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(expectedIds);
    }
    expect(requests.every((request) => request.method === 'GET')).toBe(true);

    const raw = await read(tenant, { query: '?limit=25' });
    expect(raw.status).toBe(200);
    expect(raw.headers.get('cache-control')).toBe('private, no-store');
    const text = await raw.text();
    expect(text).not.toMatch(
      /TEST-ONLY-REFERENCE|reference|requestHash|request_hash|idempotency|workspaceId|orderId/i
    );
    const body = paymentHistoryResponseSchema.parse(JSON.parse(text));
    expect(body.items.map((item) => item.id)).toEqual(expectedIds);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]!.recordedAt).toBe(at(3000).toISOString());

    // The sibling order and the other workspace's order have their own, separate histories.
    const sibling = await getPaymentHistory(
      client,
      { workspaceId: tenant.workspaceId, orderId: siblingOrderId },
      { limit: 25 }
    );
    expect(sibling.items.map((item) => item.amountMinor)).toEqual([700]);
    await expect(snapshotWorld(db)).resolves.toEqual(before);
  });

  it('keeps a page walk stable while newer entries arrive between pages', async () => {
    const { client } = harness.clientFor(tenant);
    const scope = { workspaceId: tenant.workspaceId, orderId };
    const first = await getPaymentHistory(client, scope, { limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(expectedIds.slice(0, 2));

    const arrived = await seedEntry(tenant, orderId, 'payment', 50, at(9000));
    const second = await getPaymentHistory(client, scope, { limit: 2, cursor: first.nextCursor! });
    const third = await getPaymentHistory(client, scope, { limit: 2, cursor: second.nextCursor! });
    expect([...second.items, ...third.items].map((item) => item.id)).toEqual(expectedIds.slice(2));
    expect(third.nextCursor).toBeNull();

    const fresh = await getPaymentHistory(client, scope, { limit: 1 });
    expect(fresh.items[0]!.id).toBe(arrived);
  });

  it('accepts only a cursor that is an entry of this very order, in any letter case', async () => {
    const { client } = harness.clientFor(tenant);
    const scope = { workspaceId: tenant.workspaceId, orderId };
    const siblingEntry = await db
      .select({ id: orderPaymentEntries.id })
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, siblingOrderId));
    const foreignEntry = await db
      .select({ id: orderPaymentEntries.id })
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, otherOrderId));

    for (const cursor of [siblingEntry[0]!.id, foreignEntry[0]!.id, randomUUID()]) {
      await expectApiError(
        getPaymentHistory(client, scope, { limit: 5, cursor }),
        422,
        API_ERROR_CODES.VALIDATION_FAILED
      );
    }
    for (const cursor of ['not-a-uuid', '', 'a'.repeat(300)]) {
      const refused = await read(tenant, { query: `?cursor=${cursor}` });
      expect(refused.status).toBe(422);
      expect(refused.headers.get('cache-control')).toBe('private, no-store');
    }
    const upper = await getPaymentHistory(client, scope, {
      limit: 25,
      cursor: expectedIds[1]!.toUpperCase(),
    });
    expect(upper.items.map((item) => item.id)).toEqual(expectedIds.slice(2));
  });

  it('refuses foreign, unknown, malformed and unauthenticated readers as private answers that reveal nothing', async () => {
    const outsider = harness.clientFor(other);
    const scope = { workspaceId: tenant.workspaceId, orderId };
    await expectApiError(
      getPaymentHistory(outsider.client, scope, { limit: 5 }),
      404,
      API_ERROR_CODES.WORKSPACE_NOT_FOUND
    );
    // The reader's own workspace never finds this workspace's order, and the other order is not visible here.
    await expectApiError(
      getPaymentHistory(outsider.client, { workspaceId: other.workspaceId, orderId }, { limit: 5 }),
      404,
      API_ERROR_CODES.NOT_FOUND
    );
    const insider = harness.clientFor(tenant);
    await expectApiError(
      getPaymentHistory(
        insider.client,
        { workspaceId: tenant.workspaceId, orderId: otherOrderId },
        { limit: 5 }
      ),
      404,
      API_ERROR_CODES.NOT_FOUND
    );
    await expectApiError(
      getPaymentHistory(
        insider.client,
        { workspaceId: tenant.workspaceId, orderId: randomUUID() },
        { limit: 5 }
      ),
      404,
      API_ERROR_CODES.NOT_FOUND
    );
    const anonymous = harness.clientFor(null);
    await expectApiError(getPaymentHistory(anonymous.client, scope, { limit: 5 }), 401);
    expect(anonymous.unauthorizedCalls()).toBe(1);

    const refusals = [
      await read(other),
      await read(other, { workspaceId: other.workspaceId }),
      await read(tenant, { orderId: otherOrderId }),
      await read(tenant, { orderId: 'not-a-uuid' }),
      await read(tenant, { workspaceId: 'not-a-uuid' }),
      await read(null),
    ];
    expect(refusals.map((refusal) => refusal.status)).toEqual([404, 404, 404, 404, 404, 401]);
    for (const refusal of refusals) {
      expect(refusal.headers.get('cache-control')).toBe('private, no-store');
      expect(await refusal.text()).not.toMatch(/amountMinor|recordedAt|TEST-ONLY/);
    }
  });

  it('binds the read to the session user: a substituted, rebound or malformed actor is refused by the service and the route', async () => {
    await expect(readPaymentHistory(db, serviceRequest())).resolves.toMatchObject({
      items: expect.any(Array),
    });
    // The admin's member with the agent's session account, and the agent's member with other real accounts.
    for (const overrides of [
      { memberId: admin.memberId },
      { userId: admin.userId },
      { userId: other.userId },
      { userId: 'not-a-uuid' },
      { userId: '' },
      { workspaceId: other.workspaceId },
      { workspaceId: other.workspaceId, memberId: other.memberId, userId: other.userId },
    ]) {
      await expect(readPaymentHistory(db, serviceRequest(overrides))).rejects.toMatchObject({
        kind: expect.stringMatching(/forbidden|not_found/),
      });
    }
    // A real member of another workspace never finds this workspace's order.
    await expect(
      readPaymentHistory(
        db,
        serviceRequest({
          workspaceId: other.workspaceId,
          memberId: other.memberId,
          userId: other.userId,
        })
      )
    ).rejects.toMatchObject({ kind: 'not_found' });
    await expect(readPaymentHistory(db, serviceRequest({ permissions: [] }))).rejects.toMatchObject(
      { kind: 'forbidden' }
    );

    // After the member row is rebound to another account, a membership resolved just before is refused.
    const stale = appWithFrozenMembership({
      memberId: tenant.memberId,
      role: WorkspaceRole.AGENT,
    });
    const asAgent = () =>
      stale.request(`/api/workspaces/${tenant.workspaceId}/orders/${orderId}/payment-history`, {
        headers: { 'x-test-user': tenant.userId },
      });
    expect((await asAgent()).status).toBe(200);
    await db
      .update(workspaceMembers)
      .set({ userId: other.userId })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const rebound = await asAgent();
    expect(rebound.status).toBe(403);
    expect(rebound.headers.get('cache-control')).toBe('private, no-store');
    expect(await rebound.text()).not.toMatch(/amountMinor|recordedAt/);
    await expect(readPaymentHistory(db, serviceRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    // The real lookup no longer finds the original session in this workspace at all.
    expect((await read(tenant)).status).toBe(404);
  });

  it('reads with orders.read from the stored role of every workspace role and never from a caller claim', async () => {
    for (const role of Object.values(WorkspaceRole)) {
      await db
        .update(workspaceMembers)
        .set({ role })
        .where(eq(workspaceMembers.id, tenant.memberId));
      const { client } = harness.clientFor(tenant);
      const page = await getPaymentHistory(
        client,
        { workspaceId: tenant.workspaceId, orderId },
        { limit: 25 }
      );
      expect(page.items).toHaveLength(expectedIds.length);
    }
    // The database never holds a role outside the enum, so an unknown role cannot reach the service.
    await expect(
      db
        .update(workspaceMembers)
        .set({ role: 'owner-of-everything' })
        .where(eq(workspaceMembers.id, tenant.memberId))
    ).rejects.toThrow();
    await expect(
      readPaymentHistory(db, serviceRequest({ permissions: ['products.read'] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('refuses a removed member and a workspace that is no longer active, with the real lookup and with a frozen one', async () => {
    const stale = appWithFrozenMembership({
      memberId: tenant.memberId,
      role: WorkspaceRole.AGENT,
    });
    const asFrozenAgent = () =>
      stale.request(`/api/workspaces/${tenant.workspaceId}/orders/${orderId}/payment-history`, {
        headers: { 'x-test-user': tenant.userId },
      });

    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await read(tenant)).status).toBe(404);
    expect((await asFrozenAgent()).status).toBe(403);
    await expect(readPaymentHistory(db, serviceRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    await expect(
      readPaymentHistory(db, serviceRequest({ memberId: admin.memberId, userId: admin.userId }))
    ).rejects.toMatchObject({ kind: 'forbidden' });

    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.ACTIVE })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await read(tenant)).status).toBe(200);
    expect((await asFrozenAgent()).status).toBe(200);

    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const removedReal = await read(tenant);
    expect(removedReal.status).toBe(404);
    expect(removedReal.headers.get('cache-control')).toBe('private, no-store');
    const removedFrozen = await asFrozenAgent();
    expect(removedFrozen.status).toBe(403);
    expect(await removedFrozen.text()).not.toMatch(/amountMinor|recordedAt/);
    await expect(readPaymentHistory(db, serviceRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    // Another active member of the same workspace is unaffected.
    expect((await read(admin)).status).toBe(200);
  });

  it('decides authorization and the page from one snapshot: a removal and a new entry committed mid-read change neither', async () => {
    let interfered = false;
    // Runs once, just before the entries query executes: removes the member, ends the workspace and adds an entry.
    async function interfere() {
      if (interfered) return;
      interfered = true;
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      await db
        .update(workspaces)
        .set({ status: WorkspaceStatus.DELETING })
        .where(eq(workspaces.id, tenant.workspaceId));
      await seedEntry(tenant, orderId, 'payment', 50, at(9000));
    }
    const held = holdThirdSelect(db, interfere);

    const page = await readPaymentHistory(held, serviceRequest());
    expect(interfered).toBe(true);
    // The read began while the member was active and the ledger had five entries; it sees exactly that.
    expect(page.items.map((item) => item.id)).toEqual(expectedIds);
    expect(page.nextCursor).toBeNull();

    // A read that starts afterwards is refused.
    await expect(readPaymentHistory(db, serviceRequest())).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });
});

/**
 * Wraps the database so the transaction's third `select` (the entries query, after the member and order
 * lookups) first waits for `beforeEntries`, which commits changes from another connection.
 */
function holdThirdSelect(db: Database, beforeEntries: () => Promise<void>): Database {
  const held = {
    transaction: (
      run: (tx: unknown) => Promise<unknown>,
      config: Parameters<Database['transaction']>[1]
    ) =>
      db.transaction(async (tx) => {
        let selects = 0;
        const wrapped = new Proxy(tx, {
          get(target, property) {
            const value = Reflect.get(target, property, target);
            if (property !== 'select') {
              return typeof value === 'function' ? value.bind(target) : value;
            }
            return (...args: unknown[]) => {
              selects += 1;
              const builder = (value as (...input: unknown[]) => object).apply(target, args);
              return selects === 3 ? delayExecution(builder, beforeEntries) : builder;
            };
          },
        });
        return run(wrapped);
      }, config),
  };
  return held as unknown as Database;
}

/** Wraps a query builder chain so awaiting it first waits for `beforeExecute`. */
function delayExecution(builder: object, beforeExecute: () => Promise<void>): object {
  return new Proxy(builder, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (property === 'then') {
        return (resolve: (input: unknown) => void, reject: (reason: unknown) => void) =>
          beforeExecute().then(
            () => (value as (a: unknown, b: unknown) => unknown).call(target, resolve, reject),
            reject
          );
      }
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = (value as (...input: unknown[]) => unknown).apply(target, args);
        return result !== null && typeof result === 'object'
          ? delayExecution(result, beforeExecute)
          : result;
      };
    },
  });
}
