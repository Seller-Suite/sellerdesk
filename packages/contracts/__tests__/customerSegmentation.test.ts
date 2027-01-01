import {
  CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH,
  CUSTOMER_SEGMENT_PAGE_SIZE,
  CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH,
  CUSTOMER_SEGMENT_TAG_PAGE_SIZE,
  customerSegmentSearchBodySchema,
  customerSegmentSearchResponseSchema,
  customerSegmentTagsBodySchema,
  customerSegmentTagsResponseSchema,
} from '../src';

const id = '11111111-1111-4111-8111-111111111111';
const member = { customerId: id, displayName: 'TEST-ONLY Customer', phoneLast4: '0100' };

/** Returns whether the search body parses. */
const searchOk = (body: Record<string, unknown>) =>
  customerSegmentSearchBodySchema.safeParse({ expectedMemberId: id, ...body }).success;

describe('customer segmentation bodies', () => {
  it('requires one tag id and trims the explicit search', () => {
    expect(
      customerSegmentSearchBodySchema.parse({ expectedMemberId: id, tagId: id, search: '  abc  ' })
    ).toEqual({
      expectedMemberId: id,
      tagId: id,
      search: 'abc',
    });
    expect(searchOk({})).toBe(false);
    expect(searchOk({ tagId: 'not-a-uuid' })).toBe(false);
  });

  it('rejects tag lists, unknown keys, combination rules and control characters', () => {
    expect(searchOk({ tagId: [id] })).toBe(false);
    expect(searchOk({ tagId: id, tagIds: [id] })).toBe(false);
    expect(searchOk({ tagId: id, match: 'any' })).toBe(false);
    expect(searchOk({ tagId: id, search: 'ab\u0000c' })).toBe(false);
    expect(
      customerSegmentTagsBodySchema.safeParse({ expectedMemberId: id, tagId: id }).success
    ).toBe(false);
  });

  it('counts the search in Unicode code points, not UTF-16 units', () => {
    expect(searchOk({ tagId: id, search: '😀😀' })).toBe(false);
    expect(searchOk({ tagId: id, search: '😀😀😀' })).toBe(true);
    expect(searchOk({ tagId: id, search: '😀'.repeat(120) })).toBe(true);
    expect(searchOk({ tagId: id, search: '😀'.repeat(121) })).toBe(false);
  });

  it('bounds and constrains cursors', () => {
    const longest = 'A'.repeat(CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH);
    expect(searchOk({ tagId: id, cursor: longest })).toBe(true);
    expect(searchOk({ tagId: id, cursor: `${longest}A` })).toBe(false);
    expect(searchOk({ tagId: id, cursor: 'a b' })).toBe(false);
    const tagCursor = 'A'.repeat(CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH + 1);
    expect(
      customerSegmentTagsBodySchema.safeParse({ expectedMemberId: id, cursor: tagCursor }).success
    ).toBe(false);
    expect(customerSegmentTagsBodySchema.parse({ expectedMemberId: id })).toEqual({
      expectedMemberId: id,
    });
    expect(customerSegmentTagsBodySchema.safeParse({}).success).toBe(false);
    expect(customerSegmentSearchBodySchema.safeParse({ tagId: id }).success).toBe(false);
    expect(searchOk({ expectedMemberId: 'not-a-uuid', tagId: id })).toBe(false);
  });
});

describe('customer segmentation responses', () => {
  const tag = (name: string) => ({ tagId: id, name, customerCount: 1 });
  const tagPage = (name: string) => ({ items: [tag(name)], nextCursor: null });
  const manyTags = (size: number) => ({
    items: Array.from({ length: size }, () => tag('x')),
    nextCursor: null,
  });
  const tagsOk = (body: unknown) => customerSegmentTagsResponseSchema.safeParse(body).success;

  it('counts tag names in code points and caps the page size', () => {
    expect(tagsOk(tagPage('😀'.repeat(40)))).toBe(true);
    expect(tagsOk(tagPage('😀'.repeat(41)))).toBe(false);
    expect(tagsOk(tagPage(''))).toBe(false);
    expect(tagsOk(manyTags(CUSTOMER_SEGMENT_TAG_PAGE_SIZE))).toBe(true);
    expect(tagsOk(manyTags(CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 1))).toBe(false);
  });

  it('allows only counts of customers: no balance, order totals, contact data or extra fields', () => {
    const base = {
      tag: { tagId: id, name: 'VIP' },
      matchingCount: 3,
      items: [member],
      nextCursor: null,
    };
    const segmentOk = (body: unknown) =>
      customerSegmentSearchResponseSchema.safeParse(body).success;
    expect(segmentOk(base)).toBe(true);
    for (const extra of [
      { outstandingBalance: 0 },
      { totalSpentMinor: 1 },
      { exportUrl: 'x' },
      { total: 3 },
    ]) {
      expect(segmentOk({ ...base, ...extra })).toBe(false);
    }
    expect(segmentOk({ ...base, items: [{ ...member, email: 'a@b.test' }] })).toBe(false);
    expect(segmentOk({ ...base, matchingCount: -1 })).toBe(false);
    expect(segmentOk({ ...base, matchingCount: 1.5 })).toBe(false);
    const overfull = Array.from({ length: CUSTOMER_SEGMENT_PAGE_SIZE + 1 }, () => member);
    expect(segmentOk({ ...base, items: overfull })).toBe(false);
  });
});
