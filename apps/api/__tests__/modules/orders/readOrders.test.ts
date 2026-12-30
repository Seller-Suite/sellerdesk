import { WorkspaceRole, permissionsForRole } from '@repo/contracts';

import { getOrder, listOrders } from '../../../src/modules/orders/readOrders';
import { OrderRequestError } from '../../../src/modules/orders/errors';
import { decodeOrderCursor, encodeOrderCursor } from '../../../src/modules/orders/utils';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const CONVERSATION = '6a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const AGENT = permissionsForRole(WorkspaceRole.AGENT);
const WITHOUT_INBOX = AGENT.filter((permission) => permission !== 'inbox.read');
const CREATED = new Date('2026-12-01T10:00:00.000Z');

/** A stored order row, for a given id, sequence and total. */
function orderRow(index: number, totalMinor = 21_000) {
  const id = `${index}`.repeat(8) + '-1111-4111-8111-111111111111';
  return {
    id,
    version: 1,
    orderSequence: index,
    orderNumber: `ORD-00000${index}`,
    customerId: '2d2c3b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    conversationId: CONVERSATION,
    currency: 'INR',
    status: 'new',
    paymentStatus: 'unpaid',
    fulfilmentStatus: 'unfulfilled',
    returnStatus: 'none',
    fulfilmentMethod: 'courier',
    totalMinor,
    createdAt: CREATED,
    updatedAt: CREATED,
  };
}

describe('listOrders', () => {
  it('maps rows, line counts and ledger sums into list items and a cursor at the page end', async () => {
    const [first, second, third] = [orderRow(3), orderRow(2), orderRow(1)];
    const { db } = createFakeDatabase([
      [first, second, third],
      [
        { orderId: first.id, lineCount: 2, unitCount: 5 },
        { orderId: second.id, lineCount: 1, unitCount: 2 },
      ],
      [
        { orderId: first.id, kind: 'payment', total: '10000' },
        { orderId: first.id, kind: 'refund', total: '2500' },
      ],
    ]);
    const page = await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      query: { limit: 2 },
    });
    expect(page.items.map((item) => item.orderNumber)).toEqual(['ORD-000003', 'ORD-000002']);
    expect(page.items[0]).toMatchObject({
      lineCount: 2,
      unitCount: 5,
      conversationId: CONVERSATION,
      payment: {
        paidMinor: 10_000,
        refundedMinor: 2_500,
        netPaidMinor: 7_500,
        remainingMinor: 13_500,
      },
    });
    expect(page.items[1]!.payment).toEqual({
      paidMinor: 0,
      refundedMinor: 0,
      netPaidMinor: 0,
      remainingMinor: 21_000,
    });
    expect(decodeOrderCursor(page.nextCursor!)).toBe(2);
  });

  it('shows nothing collectible on cancelled and returned list rows, and no address or notes', async () => {
    const row = { ...orderRow(1), status: 'cancelled' };
    const returned = { ...orderRow(2), status: 'returned' };
    const { db } = createFakeDatabase([
      [returned, row],
      [
        { orderId: row.id, lineCount: 1, unitCount: 2 },
        { orderId: returned.id, lineCount: 1, unitCount: 2 },
      ],
      [
        { orderId: row.id, kind: 'payment', total: '5000' },
        { orderId: returned.id, kind: 'payment', total: '5000' },
      ],
    ]);
    const page = await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      query: { limit: 25 },
    });
    for (const item of page.items) {
      expect(item.payment).toMatchObject({ netPaidMinor: 5_000, remainingMinor: 0 });
    }
    const keys = Object.keys(page.items[0]!);
    for (const forbidden of ['notes', 'internalNote', 'shippingAddress', 'items']) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it('has no cursor on the last page and hides the conversation without inbox access', async () => {
    const row = orderRow(1);
    const { db } = createFakeDatabase([
      [row],
      [{ orderId: row.id, lineCount: 1, unitCount: 2 }],
      [],
    ]);
    const page = await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: WITHOUT_INBOX,
      query: { limit: 25 },
    });
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]!.conversationId).toBeNull();
  });

  it('answers an empty workspace without reading lines or the ledger', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    const page = await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      query: { limit: 25 },
    });
    expect(page).toEqual({ items: [], nextCursor: null });
    expect(argsOf(calls, 'groupBy')).toEqual([]);
  });

  it('applies every filter and the cursor to the one workspace-scoped query', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      query: {
        limit: 10,
        status: 'confirmed',
        paymentStatus: 'paid',
        fulfilmentStatus: 'packed',
        returnStatus: 'none',
        customerId: CONVERSATION,
        orderNumber: 'ORD-000001',
        createdFrom: '2026-12-01T00:00:00.000Z',
        createdTo: '2026-12-02T00:00:00.000Z',
        cursor: encodeOrderCursor(9),
      },
    });
    expect(argsOf(calls, 'where')).toHaveLength(1);
    expect(argsOf(calls, 'limit')).toEqual([[11]]);
  });

  it('refuses a cursor it did not issue before reading anything', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    const failure = await listOrders(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      query: { limit: 25, cursor: 'garbage' },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(OrderRequestError);
    expect((failure as OrderRequestError).kind).toBe('validation_failed');
    expect((failure as OrderRequestError).fields).toHaveProperty('cursor');
    expect(calls).toEqual([]);
  });
});

describe('getOrder', () => {
  /** A full stored order row for the detail read. */
  function fullOrder() {
    return {
      ...orderRow(1),
      workspaceId: WORKSPACE,
      subtotalMinor: 20_000,
      discountMinor: 0,
      taxMinor: 1_000,
      shippingMinor: 0,
      shipRecipientName: 'Test Recipient',
      shipPhone: '+12025550123',
      shipLine1: '1 Example Road',
      shipLine2: null,
      shipCity: 'Bengaluru',
      shipState: 'Karnataka',
      shipPostalCode: '560001',
      shipCountry: 'IN',
      notes: null,
      internalNote: 'staff only',
      createdByMemberId: '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
      idempotencyKey: 'key-1',
      requestHash: 'a'.repeat(64),
    };
  }
  const line = {
    id: '9d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    variantId: '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    productName: 'Cotton kurta',
    variantLabel: 'M / Blue',
    sku: 'KUR-M-BL',
    quantity: 2,
    unitPriceMinor: 10_000,
    purchasePriceMinor: 777,
    taxBasisPoints: 500,
    discountMinor: 0,
    grossMinor: 20_000,
    netMinor: 20_000,
    taxMinor: 1_000,
    totalMinor: 21_000,
  };

  it('returns the public order with its payment summary and strips internal fields', async () => {
    const { db } = createFakeDatabase([
      [fullOrder()],
      [line],
      [{ kind: 'payment', total: '5000' }],
    ]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      orderId: fullOrder().id,
    });
    expect(order).toMatchObject({
      orderNumber: 'ORD-000001',
      conversationId: CONVERSATION,
      payment: { paidMinor: 5_000, refundedMinor: 0, netPaidMinor: 5_000, remainingMinor: 16_000 },
    });
    const text = JSON.stringify(order);
    for (const secret of ['staff only', 'key-1', 'a'.repeat(64), WORKSPACE, '777']) {
      expect(text).not.toContain(secret);
    }
  });

  it('shows nothing collectible on a cancelled order while keeping the ledger net', async () => {
    const cancelled = { ...fullOrder(), status: 'cancelled', paymentStatus: 'partially_paid' };
    const { db } = createFakeDatabase([[cancelled], [line], [{ kind: 'payment', total: '5000' }]]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      orderId: cancelled.id,
    });
    expect(order!.payment).toEqual({
      paidMinor: 5_000,
      refundedMinor: 0,
      netPaidMinor: 5_000,
      remainingMinor: 0,
    });
  });

  it('shows nothing collectible on a returned order after a full refund, keeping the ledger sums', async () => {
    const returned = { ...fullOrder(), status: 'returned', paymentStatus: 'refunded' };
    const { db } = createFakeDatabase([
      [returned],
      [line],
      [
        { kind: 'payment', total: '21000' },
        { kind: 'refund', total: '21000' },
      ],
    ]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      orderId: returned.id,
    });
    expect(order).toMatchObject({ paymentStatus: 'refunded' });
    expect(order!.payment).toEqual({
      paidMinor: 21_000,
      refundedMinor: 21_000,
      netPaidMinor: 0,
      remainingMinor: 0,
    });
  });

  it('keeps the ledger-derived remaining on a refunded non-terminal order', async () => {
    const refunded = { ...fullOrder(), status: 'delivered', paymentStatus: 'refunded' };
    const { db } = createFakeDatabase([
      [refunded],
      [line],
      [
        { kind: 'payment', total: '21000' },
        { kind: 'refund', total: '21000' },
      ],
    ]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      orderId: refunded.id,
    });
    expect(order!.payment.remainingMinor).toBe(21_000);
  });

  it('reports a zero-total order as paid with nothing remaining', async () => {
    const free = { ...fullOrder(), totalMinor: 0, paymentStatus: 'paid' };
    const { db } = createFakeDatabase([[free], [line], []]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: AGENT,
      orderId: free.id,
    });
    expect(order).toMatchObject({
      paymentStatus: 'paid',
      payment: { paidMinor: 0, netPaidMinor: 0, remainingMinor: 0 },
    });
  });

  it('hides the conversation without inbox access', async () => {
    const { db } = createFakeDatabase([[fullOrder()], [line], []]);
    const order = await getOrder(db, {
      workspaceId: WORKSPACE,
      permissions: WITHOUT_INBOX,
      orderId: fullOrder().id,
    });
    expect(order!.conversationId).toBeNull();
  });

  it('is null when the order is not in the workspace, and reads nothing further', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    expect(
      await getOrder(db, { workspaceId: WORKSPACE, permissions: AGENT, orderId: fullOrder().id })
    ).toBeNull();
    expect(argsOf(calls, 'orderBy')).toEqual([]);
  });
});
