import { WorkspaceRole, customerErasureImpactResponseSchema } from '@repo/contracts';
import {
  auditEvents,
  customers,
  orderItems,
  orderPaymentEntries,
  orders,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';

import { errorHandler } from '../../src/middleware/errorHandler';
import { requestIdMiddleware } from '../../src/middleware/requestId';
import type { RequestContext, WorkspaceMembershipFinder } from '../../src/middleware/types';
import { createCustomerPrivacyRoutes } from '../../src/modules/customerPrivacy/routes';
import { readCustomerErasureImpact } from '../../src/modules/customerPrivacy/readErasureImpact';
import { createWorkspacesDependencies } from '../../src/modules/workspaces/utils';
import {
  addPaymentEntry,
  createOrder,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const SENTINELS = [
  'SENTINEL-NAME',
  '+919000000001',
  'sentinel@example.test',
  'SENTINEL-LOCATION',
  'SENTINEL-ORDER-NOTE',
  'SENTINEL-INTERNAL-NOTE',
  'SENTINEL-PAYMENT-REF',
  'Cotton kurta',
  'KUR-M-BL',
  'Asha Rao',
  '12 MG Road',
  '+919812345678',
];
const COUNT_KEYS = [
  'internalNotes',
  'orderLineSnapshots',
  'orderNotes',
  'orders',
  'paymentEntries',
  'paymentReferences',
  'shippingSnapshots',
];

describe('customer erasure impact endpoint (real Postgres and HTTP)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let sameWorkspace: OrderTenant;
  let other: OrderTenant;
  let sessionUserId: string | null;
  let membershipOverride: WorkspaceMembershipFinder | null;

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
    sameWorkspace = await orderTenant(db, 10, tenant);
    other = await orderTenant(db);
    membershipOverride = null;
    sessionUserId = tenant.userId;
    await setRole(WorkspaceRole.ADMIN);
  });

  /** Stores the role of both tenants' acting members, which both the session lookup and the service read. */
  async function setRole(role: WorkspaceRole) {
    await db
      .update(workspaceMembers)
      .set({ role })
      .where(inArray(workspaceMembers.id, [tenant.memberId, other.memberId]));
  }

  /** The real app wiring: the real membership lookup and the real reader over the test database. */
  function buildApp() {
    const dependencies = createWorkspacesDependencies(db, async () =>
      sessionUserId ? { id: sessionUserId, name: 'TEST-ONLY', role: 'user' } : null
    );
    const routes = createCustomerPrivacyRoutes({
      getSessionUser: dependencies.getSessionUser,
      findMembership: (workspaceId, userId) =>
        (membershipOverride ?? dependencies.findMembership)(workspaceId, userId),
      readErasureImpact: (request) => readCustomerErasureImpact(db, request),
    });
    return new Hono<RequestContext>()
      .use('*', requestIdMiddleware)
      .onError(errorHandler)
      .route('/', routes);
  }

  const get = (app: ReturnType<typeof buildApp>, workspaceId: string, customerId: string) =>
    app.request(`/api/workspaces/${workspaceId}/customer-privacy/${customerId}/erasure-impact`);

  /** A cheap but complete fingerprint of every table a write could touch. */
  async function fingerprint() {
    const [
      orderRows,
      itemRows,
      entryRows,
      customerRows,
      memberRows,
      workspaceRows,
      movementRows,
      audit,
    ] = await Promise.all([
      db.select().from(orders),
      db.select().from(orderItems),
      db.select().from(orderPaymentEntries),
      db.select().from(customers),
      db.select().from(workspaceMembers),
      db.select().from(workspaces),
      db.select().from(stockMovements),
      db.select().from(auditEvents),
    ]);
    return JSON.stringify([
      orderRows,
      itemRows,
      entryRows,
      customerRows,
      memberRows,
      workspaceRows,
      movementRows,
      audit,
    ]);
  }

  /** Seeds synthetic personal data on a customer and its orders; only counts may ever leave the API. */
  async function seedSensitiveHistory() {
    await db
      .update(customers)
      .set({
        displayName: 'SENTINEL-NAME',
        phoneE164: '+919000000001',
        email: 'sentinel@example.test',
        locationLabel: 'SENTINEL-LOCATION',
      })
      .where(eq(customers.id, tenant.customerId));
    const first = await createOrder(db, tenant, [{ quantity: 1 }, { quantity: 2 }]);
    const second = await createOrder(db, tenant);
    await db
      .update(orders)
      .set({ notes: 'SENTINEL-ORDER-NOTE', internalNote: 'SENTINEL-INTERNAL-NOTE' })
      .where(eq(orders.id, first.order.id));
    await db.insert(orderPaymentEntries).values({
      workspaceId: tenant.workspaceId,
      orderId: first.order.id,
      kind: 'payment',
      amountMinor: 1234,
      method: 'upi',
      reference: 'SENTINEL-PAYMENT-REF',
      recordedByMemberId: tenant.memberId,
      idempotencyKey: 'pay-ref',
      requestHash: 'a'.repeat(64),
    });
    await addPaymentEntry(db, tenant, second.order.id, 'payment', 300);
    return { first, second };
  }

  it('answers with exact counts and nothing else, writing nothing', async () => {
    await seedSensitiveHistory();
    const before = await fingerprint();
    const response = await get(buildApp(), tenant.workspaceId, tenant.customerId);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const text = await response.text();
    const body = JSON.parse(text);
    expect(customerErasureImpactResponseSchema.parse(body)).toEqual({
      counts: {
        orders: 2,
        shippingSnapshots: 2,
        orderNotes: 1,
        internalNotes: 1,
        orderLineSnapshots: 3,
        paymentEntries: 2,
        paymentReferences: 1,
      },
      orderHistoryBlocksErasure: true,
      execution: 'not_supported',
      financialRetentionPolicy: 'unresolved',
    });
    expect(Object.keys(body).sort()).toEqual([
      'counts',
      'execution',
      'financialRetentionPolicy',
      'orderHistoryBlocksErasure',
    ]);
    expect(Object.keys(body.counts).sort()).toEqual(COUNT_KEYS);
    for (const sentinel of [...SENTINELS, tenant.customerId, tenant.workspaceId, tenant.memberId]) {
      expect(text).not.toContain(sentinel);
    }
    expect(await fingerprint()).toBe(before);
  });

  it('reports zero counts and no block for a customer without orders, and scopes to the requested customer', async () => {
    await seedSensitiveHistory();
    await createOrder(db, other);
    const response = await get(buildApp(), tenant.workspaceId, sameWorkspace.customerId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      counts: Object.fromEntries(COUNT_KEYS.map((key) => [key, 0])),
      orderHistoryBlocksErasure: false,
      execution: 'not_supported',
      financialRetentionPolicy: 'unresolved',
    });
  });

  it.each([
    [WorkspaceRole.OWNER, 200],
    [WorkspaceRole.ADMIN, 200],
    [WorkspaceRole.MODERATOR, 403],
    [WorkspaceRole.AGENT, 403],
  ])('applies the role matrix through real membership: %s gets %s', async (role, status) => {
    await seedSensitiveHistory();
    await setRole(role);
    const before = await fingerprint();
    const response = await get(buildApp(), tenant.workspaceId, tenant.customerId);
    expect(response.status).toBe(status);
    if (status === 403) {
      const text = JSON.stringify(await response.json());
      expect(SENTINELS.some((sentinel) => text.includes(sentinel))).toBe(false);
      expect(text).not.toContain('counts');
    }
    expect(await fingerprint()).toBe(before);
  });

  it('keeps tenants apart: another tenant, a missing customer and a foreign workspace look alike', async () => {
    await createOrder(db, other);
    const app = buildApp();
    const foreignCustomer = await get(app, tenant.workspaceId, other.customerId);
    const missingCustomer = await get(
      app,
      tenant.workspaceId,
      '99999999-9999-4999-8999-999999999999'
    );
    const malformedCustomer = await get(app, tenant.workspaceId, 'not-a-uuid');
    expect(foreignCustomer.status).toBe(404);
    expect(missingCustomer.status).toBe(404);
    expect(malformedCustomer.status).toBe(404);
    const reference = await foreignCustomer.json();
    expect(await missingCustomer.json()).toEqual(reference);
    expect(await malformedCustomer.json()).toEqual(reference);

    // The same admin naming the other tenant's workspace is not a member there.
    const foreignWorkspace = await get(app, other.workspaceId, other.customerId);
    expect(foreignWorkspace.status).toBe(404);
    expect(JSON.stringify(await foreignWorkspace.json())).not.toContain('counts');

    // And the other tenant's admin cannot read this tenant's customer, in either workspace.
    sessionUserId = other.userId;
    const app2 = buildApp();
    expect((await get(app2, other.workspaceId, tenant.customerId)).status).toBe(404);
    expect((await get(app2, tenant.workspaceId, tenant.customerId)).status).toBe(404);
    expect((await get(app2, other.workspaceId, other.customerId)).status).toBe(200);
  });

  it('refuses retired scope: removed member, workspace being deleted, stale role and a different user', async () => {
    await createOrder(db, tenant);
    const app = buildApp();
    expect((await get(app, tenant.workspaceId, tenant.customerId)).status).toBe(200);

    // A stale membership snapshot still claiming admin is caught by the service's own recheck.
    await setRole(WorkspaceRole.AGENT);
    membershipOverride = async (_workspaceId, _userId) => ({
      memberId: tenant.memberId,
      role: WorkspaceRole.ADMIN,
    });
    const stale = await get(app, tenant.workspaceId, tenant.customerId);
    expect(stale.status).toBe(404);
    expect(JSON.stringify(await stale.json())).not.toContain('counts');
    membershipOverride = null;
    await setRole(WorkspaceRole.ADMIN);
    expect((await get(app, tenant.workspaceId, tenant.customerId)).status).toBe(200);

    // A workspace being deleted is no longer an active scope.
    await db
      .update(workspaces)
      .set({ status: 'deleting' })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await get(app, tenant.workspaceId, tenant.customerId)).status).toBe(404);
    await db
      .update(workspaces)
      .set({ status: 'active' })
      .where(eq(workspaces.id, tenant.workspaceId));
    expect((await get(app, tenant.workspaceId, tenant.customerId)).status).toBe(200);

    // A removed member loses access immediately.
    await db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    const removed = await get(app, tenant.workspaceId, tenant.customerId);
    expect(removed.status).toBe(404);
    expect(JSON.stringify(await removed.json())).not.toContain('counts');

    // A session for a user who is no member of the workspace is refused.
    sessionUserId = other.userId;
    expect((await get(buildApp(), tenant.workspaceId, tenant.customerId)).status).toBe(404);
  });

  it('still reports history for a customer already marked erased, as the service does', async () => {
    await createOrder(db, tenant);
    await db
      .update(customers)
      .set({ erasedAt: new Date() })
      .where(eq(customers.id, tenant.customerId));
    const response = await get(buildApp(), tenant.workspaceId, tenant.customerId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      counts: { orders: 1 },
      orderHistoryBlocksErasure: true,
    });
  });

  it('answers 401 without a session and exposes no mutation path', async () => {
    await seedSensitiveHistory();
    const before = await fingerprint();
    sessionUserId = null;
    const unauthenticated = await get(buildApp(), tenant.workspaceId, tenant.customerId);
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('Cache-Control')).toBe('private, no-store');

    sessionUserId = tenant.userId;
    const app = buildApp();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await app.request(
        `/api/workspaces/${tenant.workspaceId}/customer-privacy/${tenant.customerId}/erasure-impact`,
        { method, headers: { 'content-type': 'application/json' }, body: '{"confirm":true}' }
      );
      expect(response.status).toBe(404);
    }
    const withQuery = await app.request(
      `/api/workspaces/${tenant.workspaceId}/customer-privacy/${tenant.customerId}/erasure-impact?execute=true`
    );
    expect(withQuery.status).toBe(422);
    expect(await fingerprint()).toBe(before);
  });
  it('actor-bound POST returns only same-snapshot counts, refuses wrong member and performs no mutation', async () => {
    await seedSensitiveHistory();
    const before = await fingerprint();
    const app = buildApp();
    const post = (memberId: string) =>
      app.request(
        `/api/workspaces/${tenant.workspaceId}/customer-privacy/${tenant.customerId}/erasure-impact/actor-bound`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ expectedMemberId: memberId }),
        }
      );
    expect((await post(other.memberId)).status).toBe(404);
    const accepted = await post(tenant.memberId);
    expect(accepted.status).toBe(200);
    const text = await accepted.text();
    for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);
    expect(customerErasureImpactResponseSchema.parse(JSON.parse(text)).counts.orders).toBe(2);
    expect(await fingerprint()).toBe(before);
  });
});
