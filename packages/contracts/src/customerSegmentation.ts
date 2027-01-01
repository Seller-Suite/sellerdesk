import { z } from 'zod';

import {
  CUSTOMER_DIRECTORY_NAME_MAX,
  CUSTOMER_DIRECTORY_TAG_MAX,
  countCodePoints,
  customerDirectoryListBodySchema,
} from './customerDirectory';

/**
 * Read-only customer segmentation over the existing workspace tags. A segment is exactly "the current
 * customers who carry one selected existing tag", optionally narrowed by the directory's explicit search.
 * There is no stored segment definition, no tag combination rule, no export and no campaign here, and
 * tag IDs, search text and cursors travel only in a POST body, never in a URL.
 */

/** The route segment under /api/workspaces/:workspaceId; distinct from the directory's `customers`. */
export const CUSTOMER_SEGMENT_ROUTE = 'customer-segments';
export const CUSTOMER_SEGMENT_TAGS_PATH = 'tags';
export const CUSTOMER_SEGMENT_SEARCH_PATH = 'search';

export const CUSTOMER_SEGMENT_PAGE_SIZE = 20;
export const CUSTOMER_SEGMENT_TAG_PAGE_SIZE = 50;
/**
 * A v2 member cursor carries one version byte, 32 context-fingerprint bytes, 16 customer-id bytes
 * and the last name's UTF-8 bytes. The maximum is ceil((49 + 480) * 4 / 3) = 706 characters.
 */
export const CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH = 720;
/** A v2 tag cursor carries the same 49 fixed bytes plus a name of at most 40 code points (279 characters max). */
export const CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH = 280;

/** A string of 1..max code points, matching the database's char_length limits (an emoji counts once). */
function boundedCodePoints(max: number) {
  return z.string().refine((value) => {
    const points = countCodePoints(value);
    return points >= 1 && points <= max;
  });
}

const cursorText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/** Lists one page of the workspace's existing tags, ordered by name then id; name order is the database collation's, and the id breaks ties. */
export const customerSegmentTagsBodySchema = z.strictObject({
  // Exact previously proved membership; the server compares it to the current authenticated member.
  expectedMemberId: z.uuid(),
  cursor: cursorText(CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH).optional(),
});

/** One selected existing tag, optionally the directory's explicit search, and a cursor bound to the actor, workspace, tag and search. */
export const customerSegmentSearchBodySchema = z.strictObject({
  expectedMemberId: z.uuid(),
  tagId: z.uuid(),
  search: customerDirectoryListBodySchema.shape.search,
  cursor: cursorText(CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH).optional(),
});

/** The tag exactly as stored: its id and its original-case name. */
export const customerSegmentTagSchema = z.strictObject({
  tagId: z.uuid(),
  name: boundedCodePoints(CUSTOMER_DIRECTORY_TAG_MAX),
});

/** An existing tag with the exact number of current (not erased) customers who carry it. */
export const customerSegmentTagOptionSchema = customerSegmentTagSchema.extend({
  customerCount: z.number().int().nonnegative().safe(),
});

export const customerSegmentTagsResponseSchema = z.strictObject({
  items: z.array(customerSegmentTagOptionSchema).max(CUSTOMER_SEGMENT_TAG_PAGE_SIZE),
  nextCursor: cursorText(CUSTOMER_SEGMENT_TAG_CURSOR_MAX_LENGTH).nullable(),
});

/** Identifies a customer without a full phone number, email or address, and carries no order data. */
export const customerSegmentMemberSchema = z.strictObject({
  customerId: z.uuid(),
  displayName: boundedCodePoints(CUSTOMER_DIRECTORY_NAME_MAX),
  phoneLast4: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullable(),
});

/**
 * One page of segment members ordered by name then id, with `matchingCount`: the exact number of current
 * customers matching the same tag and search in the same snapshot. It is a count of rows, not a monetary or
 * outstanding figure.
 */
export const customerSegmentSearchResponseSchema = z.strictObject({
  tag: customerSegmentTagSchema,
  matchingCount: z.number().int().nonnegative().safe(),
  items: z.array(customerSegmentMemberSchema).max(CUSTOMER_SEGMENT_PAGE_SIZE),
  nextCursor: cursorText(CUSTOMER_SEGMENT_CURSOR_MAX_LENGTH).nullable(),
});

export type CustomerSegmentTagsBody = z.infer<typeof customerSegmentTagsBodySchema>;
export type CustomerSegmentSearchBody = z.infer<typeof customerSegmentSearchBodySchema>;
export type CustomerSegmentTag = z.infer<typeof customerSegmentTagSchema>;
export type CustomerSegmentTagOption = z.infer<typeof customerSegmentTagOptionSchema>;
export type CustomerSegmentTagsResponse = z.infer<typeof customerSegmentTagsResponseSchema>;
export type CustomerSegmentMember = z.infer<typeof customerSegmentMemberSchema>;
export type CustomerSegmentSearchResponse = z.infer<typeof customerSegmentSearchResponseSchema>;
