import {
  CUSTOMER_PICKER_LIMIT,
  CUSTOMER_PICKER_QUERY_MAX,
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

  it('counts Unicode code points like the database, so 120 emoji or Malayalam letters pass and 121 fail', () => {
    const emoji = '\u{1F600}';
    const malayalam = '\u0D2E\u0D32\u0D2F\u0D3E\u0D33\u0D02';
    for (const unit of [emoji, 'a', '\u0D2E', 'e\u0301']) {
      const atLimit = unit.repeat(CUSTOMER_PICKER_QUERY_MAX / Array.from(unit).length);
      expect(Array.from(atLimit)).toHaveLength(CUSTOMER_PICKER_QUERY_MAX);
      expect(customerPickerBodySchema.parse({ search: atLimit }).search).toBe(atLimit);
      expect(customerPickerBodySchema.safeParse({ search: atLimit + 'a' }).success).toBe(false);
    }
    expect(Array.from(malayalam)).toHaveLength(6);
    expect(customerPickerBodySchema.parse({ search: ` ${malayalam} ` })).toEqual({
      search: malayalam,
    });
    expect(emoji.repeat(120).length).toBe(240);
    expect(customerPickerBodySchema.safeParse({ search: emoji.repeat(121) }).success).toBe(false);
    expect(customerPickerBodySchema.safeParse({ search: emoji.repeat(2) }).success).toBe(false);
    expect(customerPickerBodySchema.safeParse({ search: emoji.repeat(3) }).success).toBe(true);
    expect(
      customerPickerBodySchema.safeParse({ search: ' ' + emoji.repeat(120) + ' ' }).success
    ).toBe(true);
  });

  it('rejects a lone surrogate in a search and in a returned name, but accepts a valid pair', () => {
    const item = {
      customerId: '11111111-1111-4111-8111-111111111111',
      displayName: 'TEST-ONLY Customer',
      phoneLast4: null,
    };
    for (const bad of ['abc\ud83d', 'abc\ude00', '\ude00\ud83dabc', 'abc\ud83dx\ude00']) {
      expect(customerPickerBodySchema.safeParse({ search: bad }).success).toBe(false);
      expect(
        customerPickerResponseSchema.safeParse({
          items: [{ ...item, displayName: bad }],
          hasMore: false,
        }).success
      ).toBe(false);
    }
    expect(customerPickerBodySchema.safeParse({ search: 'abc\u{1F600}' }).success).toBe(true);
  });

  it('accepts a database-length display name of 120 code points and refuses 0 or 121', () => {
    const item = {
      customerId: '11111111-1111-4111-8111-111111111111',
      phoneLast4: '0100',
    };
    const parse = (displayName: string) =>
      customerPickerResponseSchema.safeParse({ items: [{ ...item, displayName }], hasMore: false });
    expect(parse('\u{1F600}'.repeat(120)).success).toBe(true);
    expect(parse('\u0D2E'.repeat(120)).success).toBe(true);
    expect(parse('\u{1F600}'.repeat(121)).success).toBe(false);
    expect(parse('').success).toBe(false);
  });
});
