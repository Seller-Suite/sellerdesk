import { ApiError } from '@repo/api-client';
import { AccessibilityInfo, Platform } from 'react-native';

import {
  canReadCustomerDirectory,
  classifyCustomerFailure,
  focusCustomerTarget,
  formatCustomerDate,
  formatCustomerLabel,
  formatCustomerMoney,
  formatPhoneLast4,
  mergeCustomerPages,
  normalizeCustomerSearch,
  parseCustomerDetail,
  parseCustomerListPage,
} from '@/customers/utils';

import { TEST_CUSTOMER_ID, TEST_DETAIL, TEST_LIST_PAGE } from '../utils/customerFixtures';

describe('canReadCustomerDirectory', () => {
  it('requires the existing customer visibility permission', () => {
    expect(canReadCustomerDirectory(['inbox.read'])).toBe(true);
    expect(canReadCustomerDirectory(['orders.read', 'orders.create'])).toBe(false);
    expect(canReadCustomerDirectory([])).toBe(false);
  });
});

describe('normalizeCustomerSearch', () => {
  it('trims and accepts a bounded term', () => {
    expect(normalizeCustomerSearch('  Asha  ')).toBe('Asha');
  });

  it.each(['', '  ', 'ab', 'a'.repeat(121), 'Asha\u0000', 'As\nha'])('rejects %j', (value) => {
    expect(normalizeCustomerSearch(value)).toBeNull();
  });

  it('counts code points, as the database does, not UTF-16 units', () => {
    expect(normalizeCustomerSearch('\u{1F600}'.repeat(120))).toBe('\u{1F600}'.repeat(120));
    expect(normalizeCustomerSearch('\u{1F600}'.repeat(121))).toBeNull();
    expect(normalizeCustomerSearch('\u{1F600}\u{1F600}')).toBeNull();
    expect(normalizeCustomerSearch('\u{1F600}\u{1F600}\u{1F600}')).not.toBeNull();
  });
});

describe('classifyCustomerFailure', () => {
  it.each([401, 403, 404])('treats an ApiError %i as a refusal', (status) => {
    expect(classifyCustomerFailure(new ApiError(status, 'refused', 'TEST-ONLY'))).toBe('forbidden');
  });

  it.each([
    ['a 400', new ApiError(400, 'bad_request', 'TEST-ONLY')],
    ['a 500', new ApiError(500, 'server_error', 'TEST-ONLY')],
    ['a plain object that only looks like a refusal', { status: 403 }],
    ['an error carrying personal detail', new Error('TEST-ONLY personal detail')],
    ['null', null],
  ])('treats %s as a transient failure', (_label, error) => {
    expect(classifyCustomerFailure(error)).toBe('failed');
  });
});

describe('response guards', () => {
  it('accepts a safe page and a matching detail, with or without order data', () => {
    expect(parseCustomerListPage(TEST_LIST_PAGE)).toEqual(TEST_LIST_PAGE);
    expect(parseCustomerDetail(TEST_DETAIL, TEST_CUSTOMER_ID)).toEqual(TEST_DETAIL);
    expect(
      parseCustomerDetail({ ...TEST_DETAIL, orders: null }, TEST_CUSTOMER_ID).orders
    ).toBeNull();
  });

  it.each([
    ['an email', { email: 'TEST-ONLY@example.invalid' }],
    ['an outstanding balance', { outstandingBalanceMinor: 5 }],
    ['an address', { address: 'TEST' }],
    ['a full phone', { phoneE164: '+12025550100' }],
  ])('fails closed on a detail that carries %s', (_label, extra) => {
    expect(() => parseCustomerDetail({ ...TEST_DETAIL, ...extra }, TEST_CUSTOMER_ID)).toThrow();
    expect(() =>
      parseCustomerListPage({
        ...TEST_LIST_PAGE,
        items: [{ ...TEST_LIST_PAGE.items[0], ...extra }],
      })
    ).toThrow();
  });

  it.each([
    ['a missing tags list', { tags: undefined }],
    ['a non-string tag', { tags: [1] }],
    ['an unknown channel', { channels: ['telegram'] }],
    ['an invalid date', { customerSince: 'yesterday' }],
    ['a fractional total', { orders: { ...TEST_DETAIL.orders, totalSpentMinor: 1.5 } }],
    ['a negative order count', { orders: { ...TEST_DETAIL.orders, totalOrders: -1 } }],
    ['a non-object detail', null],
  ])('rejects a detail with %s', (_label, patch) => {
    const detail = patch === null ? null : { ...TEST_DETAIL, ...patch };
    expect(() => parseCustomerDetail(detail, TEST_CUSTOMER_ID)).toThrow();
  });

  it.each([
    ['a non-array', { items: 'x', nextCursor: null }],
    ['a missing cursor', { items: [] }],
    [
      'too many items',
      { items: Array.from({ length: 21 }, () => TEST_LIST_PAGE.items[0]), nextCursor: 'a' },
    ],
    [
      'a full phone number',
      { items: [{ ...TEST_LIST_PAGE.items[0], phoneLast4: '+910000000001' }], nextCursor: null },
    ],
    [
      'a blank name',
      { items: [{ ...TEST_LIST_PAGE.items[0], displayName: '' }], nextCursor: null },
    ],
    ['a null item', { items: [null], nextCursor: null }],
    ['a non-object page', null],
  ])('rejects a list with %s', (_label, page) => {
    expect(() => parseCustomerListPage(page)).toThrow();
  });

  it('rejects a detail for a different customer', () => {
    expect(() => parseCustomerDetail(TEST_DETAIL, 'someone-else')).toThrow(
      'Invalid customer detail response.'
    );
  });
});

describe('mergeCustomerPages', () => {
  it('keeps server order across pages and drops a repeated customer', () => {
    const [first, second] = TEST_LIST_PAGE.items;
    expect(
      mergeCustomerPages([
        { items: [first!], nextCursor: 'a' },
        { items: [first!, second!], nextCursor: null },
      ])
    ).toEqual([first, second]);
    expect(mergeCustomerPages([])).toEqual([]);
  });
});

describe('formatters', () => {
  it('formats money from integer minor units', () => {
    expect(formatCustomerMoney('INR', 250050)).toContain('2,500.50');
  });

  it('formats dates in UTC', () => {
    expect(formatCustomerDate('2026-01-15T23:30:00.000Z')).toContain('15');
  });

  it('formats labels and phone tails', () => {
    expect(formatCustomerLabel('partially_paid')).toBe('Partially paid');
    expect(formatPhoneLast4('0001')).toBe('Phone ending 0001');
    expect(formatPhoneLast4(null)).toBeNull();
  });
});

describe('focusCustomerTarget', () => {
  afterEach(() => jest.restoreAllMocks());

  it('focuses a focusable target on web and announces nothing', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const focus = jest.fn();
    focusCustomerTarget({ focus }, 'Customers');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('does nothing on web for a missing or unfocusable target', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    expect(() => focusCustomerTarget(undefined, 'Customers')).not.toThrow();
    expect(() => focusCustomerTarget({ focus: 'no' }, 'Customers')).not.toThrow();
  });

  it('announces the pane on native without touching the target', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const focus = jest.fn();
    focusCustomerTarget({ focus }, 'Customer profile');
    expect(announce).toHaveBeenCalledWith('Customer profile');
    expect(focus).not.toHaveBeenCalled();
  });
});
