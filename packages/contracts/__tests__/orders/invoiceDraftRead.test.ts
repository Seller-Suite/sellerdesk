import {
  actorBoundInvoiceDraftPathSchema,
  actorBoundInvoiceDraftRequestSchema,
  actorBoundInvoiceDraftResponseSchema,
  invoiceDraftOrderSchema,
} from '../../src';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const line = {
  lineId: ID,
  productName: 'TEST Item',
  variantLabel: null,
  quantity: 1,
  unitPriceMinor: 100,
  taxBasisPoints: 0,
  discountMinor: 0,
  grossMinor: 100,
  netMinor: 100,
  taxMinor: 0,
  totalMinor: 100,
};
const order = {
  id: ID,
  version: 1,
  orderNumber: 'ORD-000001',
  currency: 'INR',
  status: 'new',
  paymentStatus: 'unpaid',
  items: [line],
  totals: { subtotalMinor: 100, discountMinor: 0, taxMinor: 0, shippingMinor: 0, totalMinor: 100 },
  payment: { paidMinor: 0, refundedMinor: 0, netPaidMinor: 0, remainingMinor: 100 },
};

describe('strict internal invoice draft read contract', () => {
  it('accepts exactly the existing order amount projection with member and workspace', () => {
    const response = { workspaceId: ID, memberId: OTHER_ID, order };
    expect(actorBoundInvoiceDraftResponseSchema.parse(response)).toEqual(response);
  });

  it('rejects additional request identity and invalid IDs', () => {
    expect(actorBoundInvoiceDraftRequestSchema.parse({ expectedMemberId: ID })).toEqual({
      expectedMemberId: ID,
    });
    expect(
      actorBoundInvoiceDraftRequestSchema.safeParse({ expectedMemberId: ID, userId: OTHER_ID })
        .success
    ).toBe(false);
    expect(
      actorBoundInvoiceDraftRequestSchema.safeParse({ expectedMemberId: 'invalid' }).success
    ).toBe(false);
    expect(
      actorBoundInvoiceDraftPathSchema.safeParse({ workspaceId: ID, orderId: 'invalid' }).success
    ).toBe(false);
    expect(
      actorBoundInvoiceDraftPathSchema.safeParse({ workspaceId: ID, orderId: OTHER_ID }).success
    ).toBe(true);
  });

  it.each([
    'customerId',
    'shippingAddress',
    'notes',
    'conversationId',
    'invoiceNumber',
    'issuedAt',
    'link',
  ])('rejects non-draft order field %s', (field) => {
    expect(invoiceDraftOrderSchema.safeParse({ ...order, [field]: null }).success).toBe(false);
  });

  it.each(['variantId', 'sku', 'customerAddress'])('rejects non-draft line field %s', (field) => {
    expect(
      invoiceDraftOrderSchema.safeParse({ ...order, items: [{ ...line, [field]: null }] }).success
    ).toBe(false);
  });

  it('rejects invalid minor amounts and missing actor attestation', () => {
    expect(
      invoiceDraftOrderSchema.safeParse({ ...order, items: [{ ...line, totalMinor: -1 }] }).success
    ).toBe(false);
    expect(actorBoundInvoiceDraftResponseSchema.safeParse({ workspaceId: ID, order }).success).toBe(
      false
    );
    expect(
      actorBoundInvoiceDraftResponseSchema.safeParse({
        workspaceId: ID,
        memberId: ID,
        userId: ID,
        order,
      }).success
    ).toBe(false);
  });
});
