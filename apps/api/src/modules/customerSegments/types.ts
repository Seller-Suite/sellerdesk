import type {
  CustomerSegmentSearchBody,
  CustomerSegmentSearchResponse,
  CustomerSegmentTagsBody,
  CustomerSegmentTagsResponse,
  Permission,
} from '@repo/contracts';

/** The verified caller and workspace; the service rechecks membership instead of trusting these claims. */
type CustomerSegmentCaller = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
};

export type CustomerSegmentTagsRequest = CustomerSegmentCaller & { body: CustomerSegmentTagsBody };
export type CustomerSegmentSearchRequest = CustomerSegmentCaller & {
  body: CustomerSegmentSearchBody;
};

export type CustomerSegmentTagsLister = (
  request: CustomerSegmentTagsRequest
) => Promise<CustomerSegmentTagsResponse>;

export type CustomerSegmentSearcher = (
  request: CustomerSegmentSearchRequest
) => Promise<CustomerSegmentSearchResponse>;
