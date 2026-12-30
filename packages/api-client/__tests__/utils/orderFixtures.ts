/** Synthetic order fixtures for the api-client tests: TEST-ONLY names and reserved phone numbers only. */
export const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
export const LINE_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

/** A public order as the API returns it from the step endpoints (no payment summary). */
export const PUBLIC_ORDER = {
  id: ORDER_ID,
  version: 3,
  orderNumber: 'ORD-000123',
  customerId: '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d',
  conversationId: null,
  currency: 'INR',
  status: 'processing',
  paymentStatus: 'unpaid',
  fulfilmentStatus: 'unfulfilled',
  returnStatus: 'none',
  fulfilmentMethod: 'courier',
  items: [
    {
      lineId: LINE_ID,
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

/** The order detail: the public order plus the payment summary. */
export const ORDER_DETAIL = {
  ...PUBLIC_ORDER,
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 110790 },
};

/** A recorded payment entry and the order's ledger position after it. */
export const LEDGER_RESULT = {
  entry: {
    id: '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a',
    orderId: ORDER_ID,
    kind: 'payment',
    amountMinor: 50000,
    method: 'upi',
    reference: 'TEST-ONLY-REF-1',
    recordedByMemberId: '9e8d7c6b-5a49-4837-8271-6059c4d3e2f1',
    recordedAt: '2026-12-02T11:00:00.000Z',
  },
  ledger: {
    paymentStatus: 'partially_paid',
    totalMinor: 110790,
    paidMinor: 50000,
    refundedMinor: 0,
    netMinor: 50000,
    remainingMinor: 60790,
  },
};
