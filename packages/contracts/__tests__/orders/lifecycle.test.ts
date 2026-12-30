import {
  orderLedgerSummarySchema,
  orderStepResponseSchema,
  publicLedgerEntrySchema,
  recordLedgerEntryResponseSchema,
  restockReturnResponseSchema,
} from '../../src';

const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
const ITEM_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const MEMBER_ID = '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1';

/** A public order exactly as the API returns it: every field the allowlist allows, nothing internal. */
const publicOrder = {
  id: ORDER_ID,
  version: 3,
  orderNumber: 'ORD-000123',
  customerId: '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
  conversationId: null,
  currency: 'INR',
  status: 'shipped',
  paymentStatus: 'partially_paid',
  fulfilmentStatus: 'shipped',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [
    {
      lineId: ITEM_ID,
      variantId: '3b4c5d6e-7f8a-4b9c-8d0e-1f2a3b4c5d6e',
      productName: 'TEST-ONLY Cotton Kurta',
      variantLabel: 'M / Blue',
      sku: 'TEST-SKU-1',
      quantity: 2,
      unitPriceMinor: 49900,
      taxBasisPoints: 500,
      discountMinor: 0,
      grossMinor: 99800,
      netMinor: 99800,
      taxMinor: 4990,
      totalMinor: 104790,
    },
  ],
  totals: {
    subtotalMinor: 99800,
    discountMinor: 0,
    taxMinor: 4990,
    shippingMinor: 6000,
    totalMinor: 110790,
  },
  shippingAddress: {
    recipientName: 'TEST-ONLY Recipient',
    phone: '+12025550100',
    line1: '1 Example Road',
    city: 'Testville',
    state: 'Karnataka',
    postalCode: '560001',
    country: 'IN',
  },
  notes: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};

const ledgerSummary = {
  paymentStatus: 'partially_paid',
  totalMinor: 110790,
  paidMinor: 50000,
  refundedMinor: 0,
  netMinor: 50000,
  remainingMinor: 60790,
};

const ledgerEntry = {
  id: '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a',
  orderId: ORDER_ID,
  kind: 'payment',
  amountMinor: 50000,
  method: 'upi',
  reference: 'TEST-ONLY-REF-1',
  recordedByMemberId: MEMBER_ID,
  recordedAt: '2026-12-02T11:00:00.000Z',
};

describe('order step response', () => {
  it('accepts the public order returned by a state step', () => {
    expect(orderStepResponseSchema.parse({ order: publicOrder }).order.orderNumber).toBe(
      'ORD-000123'
    );
  });

  it('rejects an order carrying a field outside the public allowlist', () => {
    expect(() =>
      orderStepResponseSchema.parse({ order: { ...publicOrder, internalNote: 'x' } })
    ).toThrow();
  });
});

describe('restock response', () => {
  it('accepts the order with the restocked line quantities', () => {
    const parsed = restockReturnResponseSchema.parse({
      order: publicOrder,
      restocked: [{ orderItemId: ITEM_ID, quantity: 1 }],
    });
    expect(parsed.restocked).toEqual([{ orderItemId: ITEM_ID, quantity: 1 }]);
  });

  it('rejects a restocked quantity of zero', () => {
    expect(() =>
      restockReturnResponseSchema.parse({
        order: publicOrder,
        restocked: [{ orderItemId: ITEM_ID, quantity: 0 }],
      })
    ).toThrow();
  });
});

describe('ledger entry responses', () => {
  it('accepts a public entry without workspace or idempotency fields', () => {
    expect(publicLedgerEntrySchema.parse(ledgerEntry).kind).toBe('payment');
  });

  it('rejects an entry that carries a workspace id', () => {
    expect(() =>
      publicLedgerEntrySchema.parse({ ...ledgerEntry, workspaceId: MEMBER_ID })
    ).toThrow();
  });

  it('rejects a zero-amount entry', () => {
    expect(() => publicLedgerEntrySchema.parse({ ...ledgerEntry, amountMinor: 0 })).toThrow();
  });

  it('accepts the order ledger summary', () => {
    expect(orderLedgerSummarySchema.parse(ledgerSummary).remainingMinor).toBe(60790);
  });

  it('accepts a recorded entry with its ledger position', () => {
    const parsed = recordLedgerEntryResponseSchema.parse({
      entry: ledgerEntry,
      ledger: ledgerSummary,
    });
    expect(parsed.ledger.netMinor).toBe(50000);
  });
});
