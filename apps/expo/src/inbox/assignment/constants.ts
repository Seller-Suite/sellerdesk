import { WorkspaceRole } from '@repo/contracts';

/** Stable first segments of the query keys; every key also carries the access scope and the sheet instance so caches never cross sessions, workspaces or visits. */
export const ASSIGNMENT_QUERY_ROOT = 'inboxAssignment';
export const ASSIGNABLE_MEMBERS_QUERY_ROOT = 'inboxAssignableMembers';

/** HTTP statuses that mean the caller may no longer read this private data; one of them closes the sheet until the access scope changes. */
export const ASSIGNMENT_REFUSAL_STATUSES: readonly number[] = [401, 403, 404];

/** Skeleton rows shown while the assignment and member list load. */
export const LOADING_ROW_COUNT = 3;

/** Plain-language role names for the member rows; the role is shown as information only and cannot be changed here. */
export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  [WorkspaceRole.OWNER]: 'Owner',
  [WorkspaceRole.ADMIN]: 'Admin',
  [WorkspaceRole.MODERATOR]: 'Moderator',
  [WorkspaceRole.AGENT]: 'Agent',
};

/** API error codes the sheet reacts to. */
export const ASSIGNMENT_API_ERRORS = {
  CONFLICT: 'assignment_conflict',
  ASSIGNEE_UNAVAILABLE: 'assignee_unavailable',
  FORBIDDEN: 'forbidden',
  CONVERSATION_NOT_FOUND: 'conversation_not_found',
} as const;
