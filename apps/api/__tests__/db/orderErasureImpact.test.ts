import { randomUUID } from 'node:crypto';

import { FULFILMENT_METHODS, permissionsForRole, WorkspaceRole } from '@repo/contracts';
import {
  type Database,
  customers,
  orders,
  orderPaymentEntries,
  workspaceMembers,
} from '@repo/database';
import { eq } from 'drizzle-orm';

import { previewCustomerOrderErasure } from '../../src/modules/customers/orderErasureImpact';
import { createManualOrder } from '../../src/modules/orders/createOrder';
import {
  addPaymentEntry,
  createOrder,
  fakeRequestHash,
  orderTenant,
  type OrderTenant,
} from '../utils/orderFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

describe('customer order erasure impact (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: OrderTenant;
  let sameWorkspace: OrderTenant;
  let otherWorkspace: OrderTenant;
  let userId: string;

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
    otherWorkspace = await orderTenant(db);
    const [member] = await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN })
      .where(eq(workspaceMembers.id, tenant.memberId))
      .returning({ userId: workspaceMembers.userId });
    if (!member?.userId) throw new Error('Synthetic fixture has no user');
    userId = member.userId;
  });

  /** Build middleware-shaped context from the synthetic fixture identity. */
  function context(role: WorkspaceRole = WorkspaceRole.ADMIN) {
    return {
      userId,
      workspace: {
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        role,
        permissions: permissionsForRole(role),
      },
    };
  }

  it('counts shipping snapshots only for actual courier and local-delivery addresses', async () => {
    for (const method of FULFILMENT_METHODS) {
      const needsAddress = method === 'courier' || method === 'local_delivery';
      await createManualOrder(db, {
        userId,
        workspaceId: tenant.workspaceId,
        memberId: tenant.memberId,
        permissions: permissionsForRole(WorkspaceRole.ADMIN),
        idempotencyKey: randomUUID(),
        input: {
          customerId: tenant.customerId,
          lines: [{ variantId: tenant.variantId, quantity: 1, discountMinor: 0 }],
          shippingMinor: 0,
          fulfilmentMethod: method,
          ...(needsAddress
            ? {
                shippingAddress: {
                  recipientName: 'Synthetic Recipient',
                  phone: '+12025550101',
                  line1: 'Synthetic Address',
                  city: 'Synthetic City',
                  state: 'Synthetic State',
                  postalCode: '999999',
                  country: 'IN',
                },
              }
            : {}),
        },
      });
    }
    await createOrder(db, sameWorkspace);
    await createOrder(db, otherWorkspace);
    const preview = await previewCustomerOrderErasure(db, context(), tenant.customerId);
    expect(preview).toMatchObject({
      status: 'preview',
      counts: { orders: 4, shippingSnapshots: 2, orderLineSnapshots: 4 },
      orderHistoryBlocksErasure: true,
      execution: 'not_supported',
    });
    expect(JSON.stringify(preview)).not.toContain('Synthetic Address');
  });

  it('counts only the requested customer; separates notes, lines and ledger entries without mutating them', async () => {
    const first = await createOrder(db, tenant, [{ quantity: 1 }, { quantity: 2 }]);
    const second = await createOrder(db, tenant);
    const same = await createOrder(db, sameWorkspace);
    const other = await createOrder(db, otherWorkspace);
    await db
      .update(orders)
      .set({ notes: 'Synthetic customer note', internalNote: 'Synthetic internal note' })
      .where(eq(orders.id, first.order.id));
    await db
      .update(orders)
      .set({ notes: 'Different customer note' })
      .where(eq(orders.id, same.order.id));
    await db
      .update(orders)
      .set({ internalNote: 'Different workspace note' })
      .where(eq(orders.id, other.order.id));

    await db.insert(orderPaymentEntries).values({
      workspaceId: tenant.workspaceId,
      orderId: first.order.id,
      kind: 'payment',
      amountMinor: 1000,
      method: 'upi',
      reference: 'Synthetic-payment-reference',
      recordedByMemberId: tenant.memberId,
      idempotencyKey: 'pay-' + randomUUID(),
      requestHash: fakeRequestHash(),
    });
    await addPaymentEntry(db, tenant, first.order.id, 'refund', 100);
    await addPaymentEntry(db, tenant, second.order.id, 'payment', 300);
    await addPaymentEntry(db, sameWorkspace, same.order.id, 'payment', 500);
    await addPaymentEntry(db, otherWorkspace, other.order.id, 'payment', 500);

    const result = await previewCustomerOrderErasure(db, context(), tenant.customerId);
    expect(result).toEqual({
      status: 'preview',
      counts: {
        orders: 2,
        shippingSnapshots: 2,
        orderNotes: 1,
        internalNotes: 1,
        orderLineSnapshots: 3,
        paymentEntries: 3,
        paymentReferences: 1,
      },
      orderHistoryBlocksErasure: true,
      execution: 'not_supported',
      financialRetentionPolicy: 'unresolved',
    });
    expect(
      await previewCustomerOrderErasure(db, context(), sameWorkspace.customerId)
    ).toMatchObject({
      status: 'preview',
      counts: {
        orders: 1,
        shippingSnapshots: 1,
        orderNotes: 1,
        internalNotes: 0,
        orderLineSnapshots: 1,
        paymentEntries: 1,
        paymentReferences: 0,
      },
    });
    const [unchanged] = await db.select().from(orders).where(eq(orders.id, first.order.id));
    expect(unchanged).toMatchObject({
      shipRecipientName: first.order.shipRecipientName,
      notes: 'Synthetic customer note',
      internalNote: 'Synthetic internal note',
    });
    const entries = await db
      .select()
      .from(orderPaymentEntries)
      .where(eq(orderPaymentEntries.orderId, first.order.id));
    expect(entries).toHaveLength(2);
    expect(entries.some((entry) => entry.reference === 'Synthetic-payment-reference')).toBe(true);

    // An already erased customer row may still have immutable history requiring review.
    await db
      .update(customers)
      .set({ erasedAt: new Date() })
      .where(eq(customers.id, tenant.customerId));
    expect(await previewCustomerOrderErasure(db, context(), tenant.customerId)).toEqual(result);
  });

  it('returns uniform not-found for other-workspace, missing and mismatched actor scope', async () => {
    await createOrder(db, otherWorkspace);
    const notFound = { status: 'not_found' };
    expect(await previewCustomerOrderErasure(db, context(), otherWorkspace.customerId)).toEqual(
      notFound
    );
    expect(await previewCustomerOrderErasure(db, context(), randomUUID())).toEqual(notFound);
    expect(
      await previewCustomerOrderErasure(
        db,
        { ...context(), userId: randomUUID() },
        tenant.customerId
      )
    ).toEqual(notFound);
    expect(
      await previewCustomerOrderErasure(
        db,
        { ...context(), workspace: { ...context().workspace, memberId: otherWorkspace.memberId } },
        tenant.customerId
      )
    ).toEqual(notFound);
  });

  it('allows an active administrator, refuses a stale role or removed membership, and denies an agent', async () => {
    const adminContext = context();
    expect(await previewCustomerOrderErasure(db, adminContext, tenant.customerId)).toMatchObject({
      status: 'preview',
      orderHistoryBlocksErasure: false,
      execution: 'not_supported',
    });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect(await previewCustomerOrderErasure(db, adminContext, tenant.customerId)).toEqual({
      status: 'not_found',
    });
    expect(
      await previewCustomerOrderErasure(db, context(WorkspaceRole.AGENT), tenant.customerId)
    ).toEqual({
      status: 'forbidden',
    });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
      .where(eq(workspaceMembers.id, tenant.memberId));
    expect(await previewCustomerOrderErasure(db, adminContext, tenant.customerId)).toEqual({
      status: 'not_found',
    });
  });
});
