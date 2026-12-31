import type { CustomerErasureImpactResponse, Permission, WorkspaceRole } from '@repo/contracts';

/** Trusted, middleware-resolved identity plus the one path input; nothing here comes from a request body. */
export type ErasureImpactRequest = {
  userId: string;
  workspaceId: string;
  memberId: string;
  role: WorkspaceRole;
  permissions: readonly Permission[];
  customerId: string;
};

/** Reads one customer's erasure impact counts, or throws a CustomerPrivacyRequestError. */
export type ErasureImpactReader = (
  request: ErasureImpactRequest
) => Promise<CustomerErasureImpactResponse>;
