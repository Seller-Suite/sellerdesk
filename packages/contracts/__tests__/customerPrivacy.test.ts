import {
  customerErasureImpactCountsSchema,
  customerErasureImpactResponseSchema,
} from '../src/customerPrivacy';

const COUNTS = {
  orders: 2,
  shippingSnapshots: 1,
  orderNotes: 1,
  internalNotes: 0,
  orderLineSnapshots: 3,
  paymentEntries: 2,
  paymentReferences: 1,
};
const PREVIEW = {
  counts: COUNTS,
  orderHistoryBlocksErasure: true,
  execution: 'not_supported',
  financialRetentionPolicy: 'unresolved',
};

describe('customer erasure impact contract', () => {
  it('accepts a consistent preview and an all-zero preview', () => {
    expect(customerErasureImpactResponseSchema.safeParse(PREVIEW).success).toBe(true);
    const zero = Object.fromEntries(Object.keys(COUNTS).map((key) => [key, 0]));
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        counts: zero,
        orderHistoryBlocksErasure: false,
      }).success
    ).toBe(true);
  });

  it('rejects extra fields so no identifier or personal text can ride along', () => {
    expect(
      customerErasureImpactResponseSchema.safeParse({ ...PREVIEW, customerName: 'x' }).success
    ).toBe(false);
    expect(
      customerErasureImpactCountsSchema.safeParse({ ...COUNTS, addresses: ['x'] }).success
    ).toBe(false);
  });

  it('never claims erasure is supported or a retention policy is settled', () => {
    expect(
      customerErasureImpactResponseSchema.safeParse({ ...PREVIEW, execution: 'supported' }).success
    ).toBe(false);
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        financialRetentionPolicy: 'resolved',
      }).success
    ).toBe(false);
  });

  it('rejects negative, fractional and missing counts', () => {
    for (const bad of [-1, 1.5, '2', null]) {
      expect(
        customerErasureImpactResponseSchema.safeParse({
          ...PREVIEW,
          counts: { ...COUNTS, orders: bad },
        }).success
      ).toBe(false);
    }
    const { paymentEntries: _omitted, ...missing } = COUNTS;
    expect(
      customerErasureImpactResponseSchema.safeParse({ ...PREVIEW, counts: missing }).success
    ).toBe(false);
  });

  it('rejects a blocking flag that disagrees with the order count', () => {
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        orderHistoryBlocksErasure: false,
      }).success
    ).toBe(false);
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        counts: { ...COUNTS, orders: 0, shippingSnapshots: 0, orderNotes: 0, internalNotes: 0 },
      }).success
    ).toBe(false);
  });

  it('rejects subset counts that exceed their parent counts', () => {
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        counts: { ...COUNTS, shippingSnapshots: 3 },
      }).success
    ).toBe(false);
    expect(
      customerErasureImpactResponseSchema.safeParse({
        ...PREVIEW,
        counts: { ...COUNTS, paymentReferences: 3 },
      }).success
    ).toBe(false);
  });
});
