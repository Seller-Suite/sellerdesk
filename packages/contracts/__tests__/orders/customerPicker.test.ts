import {
  CUSTOMER_PICKER_LIMIT,
  customerPickerBodySchema,
  customerPickerResponseSchema,
} from '../../src';

describe('manual order customer picker contract', () => {
  it('normalizes a private search but refuses short, oversized or unrelated inputs', () => {
    expect(customerPickerBodySchema.parse({ search: '  Test  ' })).toEqual({ search: 'Test' });
    for (const input of [
      { search: '  A  ' },
      { search: 'abc\u0000' },
      { search: 'abc\n' },
      { search: '\tTest' },
      { search: 'a'.repeat(121) },
      { search: 'abc', workspaceId: 'other' },
      {},
    ]) {
      expect(customerPickerBodySchema.safeParse(input).success).toBe(false);
    }
  });

  it('exposes only bounded identity and masked digits, never a phone, email or address', () => {
    const item = {
      customerId: '11111111-1111-4111-8111-111111111111',
      displayName: 'TEST-ONLY Customer',
      phoneLast4: '0100',
    };
    expect(customerPickerResponseSchema.parse({ items: [item], hasMore: false })).toEqual({
      items: [item],
      hasMore: false,
    });
    expect(
      customerPickerResponseSchema.safeParse({
        items: [{ ...item, phoneLast4: null }],
        hasMore: false,
      }).success
    ).toBe(true);
    for (const invalid of [
      { items: [{ ...item, phoneE164: '+12025550100' }], hasMore: false },
      { items: [{ ...item, phoneLast4: '+12025550100' }], hasMore: false },
      { items: Array.from({ length: CUSTOMER_PICKER_LIMIT + 1 }, () => item), hasMore: true },
      { items: [item], hasMore: false, email: 'test@example.test' },
    ])
      expect(customerPickerResponseSchema.safeParse(invalid).success).toBe(false);
  });
});
