import { ApiError } from '@repo/api-client';

import {
  canReadCustomerSegments,
  classifySegmentFailure,
  customerSegmentScopeKey,
  formatSegmentCount,
  formatSegmentPhoneLast4,
  mergeSegmentMemberPages,
  mergeSegmentTagPages,
  normalizeSegmentSearch,
  parseSegmentMembersPage,
  parseSegmentTagsPage,
} from '@/customerSegments/utils';

import {
  TEST_CUSTOMER_ID,
  TEST_MEMBERS_PAGE,
  TEST_OTHER_CUSTOMER_ID,
  TEST_OTHER_TAG_ID,
  TEST_OTHER_TAG_MEMBERS_PAGE,
  TEST_SEGMENT_SCOPE,
  TEST_TAG_ID,
  TEST_TAGS_PAGE,
} from '../utils/customerSegmentFixtures';

describe('permission', () => {
  it('requires the existing inbox.read permission and nothing else', () => {
    expect(canReadCustomerSegments(['inbox.read'])).toBe(true);
    expect(canReadCustomerSegments(['inbox.read', 'orders.read'])).toBe(true);
    expect(canReadCustomerSegments(['orders.read'])).toBe(false);
    expect(canReadCustomerSegments([])).toBe(false);
  });
});

describe('explicit search normalization', () => {
  it('trims and accepts 3 to 120 code points', () => {
    expect(normalizeSegmentSearch('  Asha  ')).toBe('Asha');
    expect(normalizeSegmentSearch('abc')).toBe('abc');
    expect(normalizeSegmentSearch('a'.repeat(120))).toBe('a'.repeat(120));
  });

  it('counts code points, so an emoji is one character and 121 is too many', () => {
    expect(normalizeSegmentSearch('😀'.repeat(120))).toBe('😀'.repeat(120));
    expect(normalizeSegmentSearch('a'.repeat(121))).toBeNull();
  });

  it('rejects short terms and control characters without sending anything', () => {
    expect(normalizeSegmentSearch('ab')).toBeNull();
    expect(normalizeSegmentSearch('   ')).toBeNull();
    expect(normalizeSegmentSearch('Asha\u0007Buyer')).toBeNull();
  });
});

describe('failure classification', () => {
  it('treats 401, 403 and 404 as refusals and everything else as retryable', () => {
    expect(classifySegmentFailure(new ApiError(401, 'x', 'TEST-ONLY'))).toBe('forbidden');
    expect(classifySegmentFailure(new ApiError(403, 'x', 'TEST-ONLY'))).toBe('forbidden');
    expect(classifySegmentFailure(new ApiError(404, 'x', 'TEST-ONLY'))).toBe('forbidden');
    expect(classifySegmentFailure(new ApiError(500, 'x', 'TEST-ONLY'))).toBe('failed');
    expect(classifySegmentFailure(new Error('TEST-ONLY'))).toBe('failed');
  });
});

describe('visit identity', () => {
  it('keys the visit by user, session, client revision, workspace and the sorted permission set', () => {
    expect(
      customerSegmentScopeKey({
        ...TEST_SEGMENT_SCOPE,
        clientRevision: 3,
        permissions: ['orders.read', 'inbox.read'],
      })
    ).toEqual([
      'customer-segments',
      'test-user',
      'test-session',
      3,
      'workspace-test-1',
      'inbox.read,orders.read',
      TEST_SEGMENT_SCOPE.memberId,
    ]);
  });
});

describe('strict contract parsing', () => {
  it('accepts a valid tag page', () => {
    expect(parseSegmentTagsPage(TEST_TAGS_PAGE)).toEqual(TEST_TAGS_PAGE);
  });

  it('rejects an unknown field, a bad cursor and a negative count', () => {
    expect(() => parseSegmentTagsPage({ ...TEST_TAGS_PAGE, balanceMinor: 1 })).toThrow();
    expect(() => parseSegmentTagsPage({ ...TEST_TAGS_PAGE, nextCursor: 'has space' })).toThrow();
    expect(() =>
      parseSegmentTagsPage({
        items: [{ tagId: TEST_TAG_ID, name: 'TEST-ONLY VIP', customerCount: -1 }],
        nextCursor: null,
      })
    ).toThrow();
  });

  it('bounds tag names to 40 code points, counting an emoji once', () => {
    const accepted = {
      items: [{ tagId: TEST_TAG_ID, name: '😀'.repeat(40), customerCount: 0 }],
      nextCursor: null,
    };
    expect(parseSegmentTagsPage(accepted)).toEqual(accepted);
    const tooLong = {
      items: [{ tagId: TEST_TAG_ID, name: '😀'.repeat(41), customerCount: 0 }],
      nextCursor: null,
    };
    expect(() => parseSegmentTagsPage(tooLong)).toThrow();
  });

  it('accepts a members page for the requested tag only', () => {
    expect(parseSegmentMembersPage(TEST_MEMBERS_PAGE, TEST_TAG_ID)).toEqual(TEST_MEMBERS_PAGE);
  });

  it('rejects a members page whose tag differs from the selected tag', () => {
    expect(() => parseSegmentMembersPage(TEST_OTHER_TAG_MEMBERS_PAGE, TEST_TAG_ID)).toThrow(
      'Invalid segment members response.'
    );
  });

  it('rejects over-sharing fields such as email, full phone or order data in a member', () => {
    const leaking = {
      ...TEST_MEMBERS_PAGE,
      items: [{ ...TEST_MEMBERS_PAGE.items[0], email: 'TEST-ONLY@example.invalid' }],
    };
    expect(() => parseSegmentMembersPage(leaking, TEST_TAG_ID)).toThrow();
    const fullPhone = {
      ...TEST_MEMBERS_PAGE,
      items: [{ ...TEST_MEMBERS_PAGE.items[0], phoneLast4: '+910000000001' }],
    };
    expect(() => parseSegmentMembersPage(fullPhone, TEST_TAG_ID)).toThrow();
  });

  it('rejects a members page with a negative matching count', () => {
    expect(() =>
      parseSegmentMembersPage({ ...TEST_MEMBERS_PAGE, matchingCount: -2 }, TEST_TAG_ID)
    ).toThrow();
  });
});

describe('page merging', () => {
  it('keeps tags in server order and drops a repeated tag', () => {
    const nextPage = {
      items: [
        TEST_TAGS_PAGE.items[1],
        {
          tagId: '00000000-0000-4000-8000-000000000104',
          name: 'TEST-ONLY Retail',
          customerCount: 0,
        },
      ],
      nextCursor: null,
    };
    expect(mergeSegmentTagPages([TEST_TAGS_PAGE, nextPage]).map((item) => item.tagId)).toEqual([
      TEST_TAG_ID,
      TEST_OTHER_TAG_ID,
      '00000000-0000-4000-8000-000000000104',
    ]);
  });

  it('keeps members in server order and drops a repeated customer', () => {
    const nextPage = { ...TEST_MEMBERS_PAGE, items: [TEST_MEMBERS_PAGE.items[1]] };
    expect(
      mergeSegmentMemberPages([TEST_MEMBERS_PAGE, nextPage]).map((item) => item.customerId)
    ).toEqual([TEST_CUSTOMER_ID, TEST_OTHER_CUSTOMER_ID]);
  });
});

describe('count and phone formatting', () => {
  it('pluralizes the exact count and groups digits', () => {
    expect(formatSegmentCount(0)).toBe('0 customers');
    expect(formatSegmentCount(1)).toBe('1 customer');
    expect(formatSegmentCount(2)).toBe('2 customers');
    expect(formatSegmentCount(1234)).toBe('1,234 customers');
  });

  it('shows only the last four digits, or nothing when absent', () => {
    expect(formatSegmentPhoneLast4('0001')).toBe('Phone ending 0001');
    expect(formatSegmentPhoneLast4(null)).toBeNull();
  });
});
