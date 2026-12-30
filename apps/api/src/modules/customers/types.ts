import type {
  CustomerDirectoryDetail,
  CustomerDirectoryListBody,
  CustomerDirectoryListResponse,
  Permission,
} from '@repo/contracts';

/** The verified caller and workspace; the service rechecks membership instead of trusting these claims. */
type CustomerDirectoryCaller = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
};

export type CustomerDirectoryListRequest = CustomerDirectoryCaller & {
  body: CustomerDirectoryListBody;
};

export type CustomerDirectoryDetailRequest = CustomerDirectoryCaller & { customerId: string };

export type CustomerDirectoryLister = (
  request: CustomerDirectoryListRequest
) => Promise<CustomerDirectoryListResponse>;

export type CustomerDirectoryDetailReader = (
  request: CustomerDirectoryDetailRequest
) => Promise<CustomerDirectoryDetail>;
