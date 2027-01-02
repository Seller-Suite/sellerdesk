import type { Permission, ReturnPositionResponse, WorkspaceRole } from '@repo/contracts';

/** What the trusted caller (the route) passes: tenant and member come from the validated session, never a body. */
export type ReturnPositionRequest = {
  /** The signed-in session account; the member must still belong to exactly this user. */
  userId: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  /** Actor-bound read additionally pins the exact original membership role. */
  role?: WorkspaceRole;
  orderId: string;
};

/** Reads the return and restock position of one order of the workspace. */
export type ReturnPositionReader = (
  request: ReturnPositionRequest
) => Promise<ReturnPositionResponse>;
