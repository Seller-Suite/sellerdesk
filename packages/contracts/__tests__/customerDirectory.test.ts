import {
  CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH,
  CUSTOMER_DIRECTORY_NAME_MAX,
  CUSTOMER_DIRECTORY_PAGE_SIZE,
  CUSTOMER_DIRECTORY_TAG_MAX,
  countCodePoints,
  customerDirectoryDetailSchema,
  customerDirectoryListBodySchema,
  customerDirectoryListResponseSchema,
} from '../src';

const id = '11111111-1111-4111-8111-111111111111';
const item = { customerId: id, displayName: 'TEST-ONLY Customer', phoneLast4: '0100' };
const detail = {
  ...item,
  channels: ['whatsapp'],
  customerSince: '2026-01-01T00:00:00.000Z',
  tags: ['TEST-ONLY tag'],
  orders: {
    totalOrders: 1,
    totalSpentMinor: 12000,
    currency: 'INR',
    recent: [
      {
        orderId: id,
        orderNumber: 'ORD-000001',
        status: 'new',
        placedAt: '2026-01-02T00:00:00.000Z',
        totalMinor: 12000,
        currency: 'INR',
      },
    ],
  },
};

describe('customer directory list body', () => {
  it('normalizes a private search, allows listing without one, and takes an opaque cursor', () => {
    expect(customerDirectoryListBodySchema.parse({ search: '  Test  ' })).toEqual({
      search: 'Test',
    });
    expect(customerDirectoryListBodySchema.parse({})).toEqual({});
    expect(customerDirectoryListBodySchema.parse({ cursor: 'abc_-123' })).toEqual({
      cursor: 'abc_-123',
    });
  });

  it('refuses short, oversized, control-character, malformed-cursor and unknown inputs', () => {
    for (const input of [
      { search: '  A  ' },
      { search: '' },
      { search: 'abc\u0000' },
      { search: 'abc\n' },
      { search: 'a'.repeat(121) },
      { cursor: '' },
      { cursor: 'has space' },
      { cursor: 'a'.repeat(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH + 1) },
      { search: 'abc', workspaceId: 'other' },
    ]) {
      expect(customerDirectoryListBodySchema.safeParse(input).success).toBe(false);
    }
  });
});

describe('code-point limits that match the database', () => {
  const emoji = '\u{1F600}';

  it('counts an emoji once, as char_length does, not as two UTF-16 units', () => {
    expect(emoji.length).toBe(2);
    expect(countCodePoints(emoji)).toBe(1);
    expect(countCodePoints('a\u{1F600}b')).toBe(3);
  });

  it('accepts a search of 3 to 120 code points and refuses 2 or 121', () => {
    const parse = (search: string) => customerDirectoryListBodySchema.safeParse({ search }).success;
    expect(parse(emoji.repeat(120))).toBe(true);
    expect(parse(emoji.repeat(121))).toBe(false);
    expect(parse(emoji.repeat(3))).toBe(true);
    expect(parse(emoji.repeat(2))).toBe(false);
  });

  it('accepts a 120 code-point name and 40 code-point tag, and refuses one more', () => {
    const name = (displayName: string) =>
      customerDirectoryListResponseSchema.safeParse({
        items: [{ ...item, displayName }],
        nextCursor: null,
      }).success;
    expect(name(emoji.repeat(CUSTOMER_DIRECTORY_NAME_MAX))).toBe(true);
    expect(name(emoji.repeat(CUSTOMER_DIRECTORY_NAME_MAX + 1))).toBe(false);
    expect(name('')).toBe(false);
    const tag = (value: string) =>
      customerDirectoryDetailSchema.safeParse({ ...detail, tags: [value] }).success;
    expect(tag(emoji.repeat(CUSTOMER_DIRECTORY_TAG_MAX))).toBe(true);
    expect(tag(emoji.repeat(CUSTOMER_DIRECTORY_TAG_MAX + 1))).toBe(false);
  });

  it('allows a cursor up to the documented worst case of 662 characters', () => {
    expect(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH).toBeGreaterThanOrEqual(662);
    const nextCursor = 'a'.repeat(662);
    expect(
      customerDirectoryListResponseSchema.safeParse({ items: [item], nextCursor }).success
    ).toBe(true);
    expect(customerDirectoryListBodySchema.safeParse({ cursor: nextCursor }).success).toBe(true);
  });
});

describe('customer directory responses', () => {
  it('bounds a page and refuses any private field', () => {
    expect(customerDirectoryListResponseSchema.parse({ items: [item], nextCursor: null })).toEqual({
      items: [item],
      nextCursor: null,
    });
    expect(
      customerDirectoryListResponseSchema.safeParse({
        items: Array.from({ length: CUSTOMER_DIRECTORY_PAGE_SIZE + 1 }, () => item),
        nextCursor: null,
      }).success
    ).toBe(false);
    for (const extra of [{ phoneE164: '+12025550100' }, { email: 'a@example.test' }]) {
      expect(
        customerDirectoryListResponseSchema.safeParse({
          items: [{ ...item, ...extra }],
          nextCursor: null,
        }).success
      ).toBe(false);
    }
  });

  it('accepts a detail with or without order data and refuses balances and PII fields', () => {
    expect(customerDirectoryDetailSchema.parse(detail)).toEqual(detail);
    expect(customerDirectoryDetailSchema.parse({ ...detail, orders: null }).orders).toBeNull();
    for (const extra of [
      { outstandingMinor: 1 },
      { phoneE164: '+12025550100' },
      { email: 'a@example.test' },
      { locationLabel: 'TEST-ONLY' },
    ]) {
      expect(customerDirectoryDetailSchema.safeParse({ ...detail, ...extra }).success).toBe(false);
    }
    expect(
      customerDirectoryDetailSchema.safeParse({ ...detail, channels: ['telegram'] }).success
    ).toBe(false);
    expect(
      customerDirectoryDetailSchema.safeParse({
        ...detail,
        orders: { ...detail.orders, totalSpentMinor: -1 },
      }).success
    ).toBe(false);
  });
});
