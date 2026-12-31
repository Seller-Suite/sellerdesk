import type {
  CustomerSegmentMembersPage,
  CustomerSegmentScope,
  CustomerSegmentTagPage,
} from '@/customerSegments/types';

/** Every value here is TEST-ONLY synthetic data; no real customer, tag or workspace is represented. */
export const TEST_SEGMENT_SCOPE: CustomerSegmentScope = {
  userId: 'test-user',
  sessionId: 'test-session',
  clientRevision: 0,
  workspaceId: 'workspace-test-1',
  memberId: '00000000-0000-4000-8000-000000000900',
  permissions: ['inbox.read'],
};

export const TEST_TAG_ID = '00000000-0000-4000-8000-000000000101';
export const TEST_OTHER_TAG_ID = '00000000-0000-4000-8000-000000000102';
export const TEST_EMPTY_TAG_ID = '00000000-0000-4000-8000-000000000103';
export const TEST_CUSTOMER_ID = '00000000-0000-4000-8000-000000000001';
export const TEST_OTHER_CUSTOMER_ID = '00000000-0000-4000-8000-000000000002';
export const TEST_THIRD_CUSTOMER_ID = '00000000-0000-4000-8000-000000000003';

/** Two existing tags: one with two customers, one with a large exact count and an emoji name (40 code points max). */
export const TEST_TAGS_PAGE: CustomerSegmentTagPage = {
  items: [
    { tagId: TEST_TAG_ID, name: 'TEST-ONLY VIP', customerCount: 2 },
    { tagId: TEST_OTHER_TAG_ID, name: 'TEST-ONLY Wholesale 🛍️', customerCount: 1234 },
  ],
  nextCursor: null,
};

/** Members of the first tag; `matchingCount` equals the two rows, and a second page is not present. */
export const TEST_MEMBERS_PAGE: CustomerSegmentMembersPage = {
  tag: { tagId: TEST_TAG_ID, name: 'TEST-ONLY VIP' },
  matchingCount: 2,
  items: [
    { customerId: TEST_CUSTOMER_ID, displayName: 'TEST-ONLY Asha Buyer', phoneLast4: '0001' },
    { customerId: TEST_OTHER_CUSTOMER_ID, displayName: 'TEST-ONLY Ravi Buyer', phoneLast4: null },
  ],
  nextCursor: null,
};

/** Members of the second tag, used to prove that a stale response for another tag is never rendered. */
export const TEST_OTHER_TAG_MEMBERS_PAGE: CustomerSegmentMembersPage = {
  tag: { tagId: TEST_OTHER_TAG_ID, name: 'TEST-ONLY Wholesale 🛍️' },
  matchingCount: 1234,
  items: [
    { customerId: TEST_THIRD_CUSTOMER_ID, displayName: 'TEST-ONLY Zoya Buyer', phoneLast4: '9999' },
  ],
  nextCursor: null,
};

/**
 * Collects every rendered string a test can see: text children and accessibility labels, in tree order. The tree is
 * the test renderer's JSON, so class names and other props are deliberately not included.
 */
export function collectRenderedText(node: unknown, parts: string[] = []): string[] {
  if (typeof node === 'string') {
    parts.push(node);
    return parts;
  }
  if (Array.isArray(node)) {
    node.forEach((child) => collectRenderedText(child, parts));
    return parts;
  }
  if (node && typeof node === 'object') {
    const element = node as { props?: Record<string, unknown>; children?: unknown };
    const label = element.props?.accessibilityLabel;
    if (typeof label === 'string') parts.push(label);
    collectRenderedText(element.children, parts);
  }
  return parts;
}
