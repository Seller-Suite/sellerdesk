import type { Permission, ReturnPositionLine, ReturnPositionResponse } from '@repo/contracts';

import type { OrderTarget } from '../../src/api/orderRequests';
import type { OrderDetailView } from '../../src/types';

/** Synthetic order fixtures for the orders tests: TEST-ONLY names and reserved phone numbers only. */
export const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const ORDER_ID = '7b1f3c2e-8a4d-4f6e-9b1a-2c3d4e5f6a7b';
export const USER_ID = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';
export const SECOND_USER_ID = '6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e';
export const SECOND_WORKSPACE_ID = '9e0f1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b';
export const LINE_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
export const SECOND_LINE_ID = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
export const LEDGER_ENTRY_ID = '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a';

/** Every permission the order screens act on; a member holding all of them is shown every step. */
export const FULL_ORDER_PERMISSIONS: readonly Permission[] = [
  'orders.read',
  'orders.create',
  'orders.recordPayment',
  'orders.recordRefund',
];

/** A complete order target for the test user, workspace and order, with any part replaced. */
export function buildOrderTarget(overrides: Partial<OrderTarget> = {}): OrderTarget {
  return {
    userId: USER_ID,
    workspaceId: WORKSPACE_ID,
    orderId: ORDER_ID,
    permissions: FULL_ORDER_PERMISSIONS,
    ...overrides,
  };
}

/** One order line as the detail returns it, with the amounts the order recorded. */
export function buildOrderItem(
  overrides: Partial<OrderDetailView['items'][number]> = {}
): OrderDetailView['items'][number] {
  return {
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
    ...overrides,
  };
}

/** An order detail in the processing state with one unpaid line; overrides replace any field. */
export function buildOrderDetail(overrides: Partial<OrderDetailView> = {}): OrderDetailView {
  return {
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
    items: [buildOrderItem()],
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
    payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 110790 },
    ...overrides,
  };
}

/** The public order a step endpoint returns: the detail without the payment summary. */
export function buildPublicOrder(
  overrides: Partial<OrderDetailView> = {}
): Omit<OrderDetailView, 'payment'> {
  const { payment: _payment, ...publicOrder } = buildOrderDetail(overrides);
  return publicOrder;
}

/** A recorded payment entry and the order's ledger position after it. */
export const LEDGER_RESULT = {
  entry: {
    id: LEDGER_ENTRY_ID,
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

/** A restock result for one line, in the shape the restock endpoint returns. */
export function buildRestockResult(quantity = 1) {
  return {
    order: buildPublicOrder({ returnStatus: 'received', version: 5 }),
    restocked: [{ orderItemId: LINE_ID, quantity }],
  };
}

/** One line of a return position: shipped units and no restock recorded, unless overridden. */
export function buildReturnPositionLine(
  overrides: Partial<ReturnPositionLine> = {}
): ReturnPositionLine {
  return {
    orderItemId: LINE_ID,
    orderedQuantity: 2,
    deductedQuantity: 2,
    restockedQuantity: null,
    ...overrides,
  };
}

/** A return position as the server reads it for a received return with one open line; overrides replace any field. */
export function buildReturnPosition(
  overrides: Partial<ReturnPositionResponse> = {}
): ReturnPositionResponse {
  return {
    orderId: ORDER_ID,
    orderVersion: 3,
    status: 'delivered',
    fulfilmentStatus: 'delivered',
    returnStatus: 'received',
    ledger: 'deducted',
    restockOpen: true,
    lines: [buildReturnPositionLine()],
    ...overrides,
  };
}
