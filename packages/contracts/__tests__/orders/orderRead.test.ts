import {
  listOrdersQuerySchema,
  listOrdersResponseSchema,
  orderDetailSchema,
  orderListItemSchema,
  orderPaymentSummarySchema,
  ORDER_LIST_DEFAULT_LIMIT,
  ORDER_LIST_MAX_LIMIT,
  toOrderPaymentSummary,
} from '../../src';

/** A valid v4 UUID built from one repeated hex digit. */
const ID = (digit: string) =>
  `${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;

const listItem = {
  id: ID('1'),
  orderNumber: 'ORD-000001',
  customerId: ID('2'),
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
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

describe('listOrdersQuerySchema', () => {
  it('defaults the page size and accepts an empty query', () => {
    expect(listOrdersQuerySchema.parse({})).toEqual({ limit: ORDER_LIST_DEFAULT_LIMIT });
  });

  it('coerces the limit from a query string and bounds it', () => {
    expect(listOrdersQuerySchema.parse({ limit: '40' }).limit).toBe(40);
    expect(listOrdersQuerySchema.parse({ limit: String(ORDER_LIST_MAX_LIMIT) }).limit).toBe(
      ORDER_LIST_MAX_LIMIT
    );
    for (const limit of ['0', '-1', String(ORDER_LIST_MAX_LIMIT + 1), '1.5', 'abc', '']) {
      expect(listOrdersQuerySchema.safeParse({ limit }).success).toBe(false);
    }
  });

  it('accepts each state filter only with a known value', () => {
    const query = {
      status: 'confirmed',
      paymentStatus: 'partially_paid',
      fulfilmentStatus: 'packed',
      returnStatus: 'requested',
    };
    expect(listOrdersQuerySchema.parse(query)).toMatchObject(query);
    for (const key of Object.keys(query)) {
      expect(listOrdersQuerySchema.safeParse({ [key]: 'held' }).success).toBe(false);
    }
  });

  it('lowercases a customer id and normalises an order number to the stored form', () => {
    const parsed = listOrdersQuerySchema.parse({
      customerId: ID('A'),
      orderNumber: ' ord-000123 ',
    });
    expect(parsed.customerId).toBe(ID('a'));
    expect(parsed.orderNumber).toBe('ORD-000123');
  });

  it('rejects a partial or malformed order number and a bad customer id', () => {
    for (const orderNumber of ['123', 'ORD-1', 'ORD-12345678901', 'ORD-00012a', "ORD-000001'"]) {
      expect(listOrdersQuerySchema.safeParse({ orderNumber }).success).toBe(false);
    }
    expect(listOrdersQuerySchema.safeParse({ customerId: 'nope' }).success).toBe(false);
  });

  it('requires an ordered date window and ISO dates', () => {
    const from = '2026-12-01T00:00:00.000Z';
    const to = '2026-12-02T00:00:00.000Z';
    expect(listOrdersQuerySchema.safeParse({ createdFrom: from, createdTo: to }).success).toBe(
      true
    );
    expect(listOrdersQuerySchema.safeParse({ createdFrom: to, createdTo: from }).success).toBe(
      false
    );
    expect(listOrdersQuerySchema.safeParse({ createdFrom: from, createdTo: from }).success).toBe(
      false
    );
    expect(listOrdersQuerySchema.safeParse({ createdFrom: '2026-12-01' }).success).toBe(false);
    expect(
      listOrdersQuerySchema.safeParse({ createdFrom: '2026-12-01T05:30:00+05:30' }).success
    ).toBe(true);
  });

  it('bounds the cursor to base64url characters', () => {
    expect(listOrdersQuerySchema.safeParse({ cursor: 'eyJ2IjoxLCJzIjo1fQ' }).success).toBe(true);
    expect(listOrdersQuerySchema.safeParse({ cursor: 'not valid!' }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ cursor: 'a'.repeat(257) }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ cursor: '' }).success).toBe(false);
  });

  it('rejects a workspace or any unknown key, so the tenant never comes from the query', () => {
    expect(listOrdersQuerySchema.safeParse({ workspaceId: ID('3') }).success).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ q: 'asha' }).success).toBe(false);
  });
});

describe('toOrderPaymentSummary', () => {
  it('reports paid, refunded, net and the per-order remaining amount', () => {
    expect(toOrderPaymentSummary(21_000, 5_000, 1_000, 'confirmed')).toEqual({
      paidMinor: 5_000,
      refundedMinor: 1_000,
      netPaidMinor: 4_000,
      remainingMinor: 17_000,
    });
  });

  it('shows nothing remaining once fully paid and never a negative amount', () => {
    expect(toOrderPaymentSummary(21_000, 21_000, 0, 'confirmed').remainingMinor).toBe(0);
    expect(toOrderPaymentSummary(0, 0, 0, 'new')).toMatchObject({ remainingMinor: 0 });
  });

  it('keeps gross paid and refunded above the single-amount cap while net stays within it', () => {
    const summary = toOrderPaymentSummary(21_000, 5_000_000_000, 4_999_979_000, 'delivered');
    expect(summary).toEqual({
      paidMinor: 5_000_000_000,
      refundedMinor: 4_999_979_000,
      netPaidMinor: 21_000,
      remainingMinor: 0,
    });
  });

  it('shows nothing collectible on a cancelled order while keeping the ledger net', () => {
    expect(toOrderPaymentSummary(21_000, 0, 0, 'cancelled')).toEqual({
      paidMinor: 0,
      refundedMinor: 0,
      netPaidMinor: 0,
      remainingMinor: 0,
    });
    expect(toOrderPaymentSummary(21_000, 5_000, 0, 'cancelled')).toMatchObject({
      netPaidMinor: 5_000,
      remainingMinor: 0,
    });
    expect(toOrderPaymentSummary(21_000, 5_000, 5_000, 'cancelled')).toMatchObject({
      netPaidMinor: 0,
      remainingMinor: 0,
    });
  });

  it('shows nothing collectible on a returned order, fully refunded or not, keeping the ledger net', () => {
    expect(toOrderPaymentSummary(21_000, 21_000, 21_000, 'returned')).toEqual({
      paidMinor: 21_000,
      refundedMinor: 21_000,
      netPaidMinor: 0,
      remainingMinor: 0,
    });
    expect(toOrderPaymentSummary(21_000, 5_000, 0, 'returned')).toMatchObject({
      netPaidMinor: 5_000,
      remainingMinor: 0,
    });
    expect(toOrderPaymentSummary(21_000, 0, 0, 'returned').remainingMinor).toBe(0);
  });

  it('leaves every non-terminal status on the ledger-derived remaining, refunded or not', () => {
    for (const status of ['new', 'confirmed', 'processing', 'shipped', 'delivered'] as const) {
      expect(toOrderPaymentSummary(21_000, 5_000, 1_000, status).remainingMinor).toBe(17_000);
      expect(toOrderPaymentSummary(21_000, 21_000, 21_000, status).remainingMinor).toBe(21_000);
    }
  });

  it('refuses a refund above the payments, which the ledger can never hold', () => {
    expect(() => toOrderPaymentSummary(21_000, 1_000, 5_000, 'confirmed')).toThrow();
  });
});

describe('response schemas', () => {
  it('accepts a list item and a page, and rejects any extra field', () => {
    expect(orderListItemSchema.parse(listItem)).toEqual(listItem);
    expect(
      listOrdersResponseSchema.parse({ items: [listItem], nextCursor: null }).items
    ).toHaveLength(1);
    expect(orderListItemSchema.safeParse({ ...listItem, workspaceId: ID('3') }).success).toBe(
      false
    );
    expect(orderListItemSchema.safeParse({ ...listItem, idempotencyKey: 'k' }).success).toBe(false);
    expect(
      listOrdersResponseSchema.safeParse({ items: [], nextCursor: null, total: 4 }).success
    ).toBe(false);
  });

  it('keeps the payment summary strict and in whole minor units', () => {
    expect(orderPaymentSummarySchema.safeParse({ ...listItem.payment, extra: 1 }).success).toBe(
      false
    );
    expect(
      orderPaymentSummarySchema.safeParse({ ...listItem.payment, paidMinor: 1.5 }).success
    ).toBe(false);
  });

  it('rejects a detail that carries a cost price or tenant field', () => {
    const detail = {
      id: ID('1'),
      version: 2,
      orderNumber: 'ORD-000001',
      customerId: ID('2'),
      conversationId: null,
      currency: 'INR',
      status: 'new',
      paymentStatus: 'unpaid',
      fulfilmentStatus: 'unfulfilled',
      returnStatus: 'none',
      fulfilmentMethod: 'courier',
      items: [],
      totals: { subtotalMinor: 0, discountMinor: 0, taxMinor: 0, shippingMinor: 0, totalMinor: 0 },
      shippingAddress: {
        recipientName: 'Test Recipient',
        phone: '+12025550123',
        line1: '1 Example Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        country: 'IN',
      },
      notes: null,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      payment: listItem.payment,
    };
    expect(orderDetailSchema.safeParse(detail).success).toBe(true);
    expect(orderDetailSchema.safeParse({ ...detail, workspaceId: ID('3') }).success).toBe(false);
    expect(orderDetailSchema.safeParse({ ...detail, internalNote: 'x' }).success).toBe(false);
  });
});
