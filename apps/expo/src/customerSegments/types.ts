import type {
  CustomerSegmentSearchBody,
  CustomerSegmentSearchResponse,
  CustomerSegmentTagsBody,
  CustomerSegmentTagsResponse,
} from '@repo/contracts';

/** One page of the workspace's existing tags with exact current-customer counts; `nextCursor` is null on the last page. */
export type CustomerSegmentTagPage = CustomerSegmentTagsResponse;

/** One page of a selected tag's members with the exact matching count; `nextCursor` is null on the last page. */
export type CustomerSegmentMembersPage = CustomerSegmentSearchResponse;

export type CustomerSegmentReadOptions = { signal?: AbortSignal };

/**
 * Port the staged segmentation transport implements; the UI never builds URLs itself. Tag ids, search terms and
 * cursors reach the reader only through these request objects, never through a URL.
 */
export type CustomerSegmentReader = {
  listTags: (
    workspaceId: string,
    request: CustomerSegmentTagsBody,
    options: CustomerSegmentReadOptions
  ) => Promise<CustomerSegmentTagPage>;
  searchSegment: (
    workspaceId: string,
    request: CustomerSegmentSearchBody,
    options: CustomerSegmentReadOptions
  ) => Promise<CustomerSegmentMembersPage>;
};

/**
 * The verified session, client and active workspace the segments may read for; absent means fail closed.
 * Every field is part of the visit identity, so a change of any of them retires the whole visit.
 */
export type CustomerSegmentScope = {
  userId: string;
  sessionId: string;
  clientRevision: number;
  workspaceId: string;
  memberId: string;
  permissions: readonly string[];
};

/** A refusal (401, 403 or 404) closes the segments view; anything else is a transient, retryable failure. */
export type CustomerSegmentFailureKind = 'forbidden' | 'failed';

/**
 * Identifies one exact tag and search filter by a monotonic generation. `isLatest` reads the live generation, so a
 * read or retained callback created for an earlier filter (including an A -> B -> A return) can tell it is stale.
 */
export type CustomerSegmentFilterGuard = { generation: number; isLatest: () => boolean };
