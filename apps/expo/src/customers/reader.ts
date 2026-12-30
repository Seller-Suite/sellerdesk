import {
  getCustomerDirectoryDetail,
  listCustomerDirectory,
  type ApiClient,
} from '@repo/api-client';

import type { CustomerDirectoryReader } from './types';

/** Adapts one typed, session-authenticated API client to the directory's read port; the server stays the authority. */
export function createCustomerDirectoryReader(client: ApiClient): CustomerDirectoryReader {
  return {
    listCustomers: (workspaceId, request, { signal }) =>
      listCustomerDirectory(client, workspaceId, request, { signal }),
    getCustomer: (workspaceId, customerId, { signal }) =>
      getCustomerDirectoryDetail(client, workspaceId, customerId, { signal }),
  };
}
