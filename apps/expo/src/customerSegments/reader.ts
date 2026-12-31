import {
  listCustomerSegmentTags,
  searchCustomerSegment,
  type CustomerSegmentClient,
} from '@repo/api-client';

import type { CustomerSegmentReader } from './types';

/** Adapts one staged segmentation transport to the reader port; the server stays the authority. */
export function createCustomerSegmentReader(client: CustomerSegmentClient): CustomerSegmentReader {
  return {
    listTags: (workspaceId, request, { signal }) =>
      listCustomerSegmentTags(client, workspaceId, request, { signal }),
    searchSegment: (workspaceId, request, { signal }) =>
      searchCustomerSegment(client, workspaceId, request, { signal }),
  };
}
