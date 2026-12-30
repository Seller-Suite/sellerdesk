import { AuditAction } from '@repo/contracts';

/** Prefix of the advisory lock that serialises retries of one idempotency key by one member in one workspace. */
export const MEMBER_ADMIN_KEY_LOCK_PREFIX = 'workspace-member-admin';

/** What the audit rows of member administration say they act on. */
export const MEMBER_AUDIT_TARGET_TYPE = 'workspace_member';

/** The audit actions a member-administration request can write; a replayed key is found among these. */
export const MEMBER_ADMIN_AUDIT_ACTIONS: readonly AuditAction[] = [
  AuditAction.MEMBER_ROLE_CHANGED,
  AuditAction.MEMBER_REMOVED,
  AuditAction.MEMBER_LEFT,
];

/** A hard cap on one roster response until member pagination exists. */
export const MEMBER_ROSTER_LIMIT = 200;

/** Shape of a workspace, member or user id; anything else cannot match a row. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The path segment under a workspace that holds the member routes. */
export const MEMBERS_ROUTE_SEGMENT = 'members';

export const MEMBER_ADMIN_MESSAGES = {
  VALIDATION_FAILED: 'Check the highlighted fields.',
  IDEMPOTENCY_KEY_REQUIRED: 'The Idempotency-Key header must be 1 to 128 printable characters.',
  WRITES_DISABLED: 'Changing members is not available yet.',
  MEMBER_NOT_FOUND: 'That member is not in this workspace.',
  VERSION_CONFLICT: 'This member changed since you loaded the list. Refresh and try again.',
  LAST_OWNER_PROTECTED: 'A workspace must keep at least one owner.',
  ROLE_UNCHANGED: 'The member already has that role.',
  IDEMPOTENCY_CONFLICT: 'This request key was already used for a different change.',
} as const;
