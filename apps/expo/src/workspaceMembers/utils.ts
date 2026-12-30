import { ApiError } from '@repo/api-client';
import { MEMBER_ADMIN_ERROR_CODES, type ManagedMember } from '@repo/contracts';

import { MEMBERS_COPY, MEMBER_MANAGEMENT_QUERY_KEY } from './constants';
import type { MemberFailure, PendingMemberAction } from './types';

/** The roster's query key: the authorization scope (user, session, client, workspace, permissions) and this mounted view are in it, so no list is reused across them. */
export function memberManagementKey(scopeKey: string, mountId: string) {
  return [MEMBER_MANAGEMENT_QUERY_KEY, scopeKey, mountId] as const;
}

/** The prefix that selects every roster of one authorization scope. */
export function memberManagementScopeKey(scopeKey: string) {
  return [MEMBER_MANAGEMENT_QUERY_KEY, scopeKey] as const;
}

/** Reports whether a failed change means the signed-in person has lost the workspace itself, not just one member. */
export function isWorkspaceAccessLost(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 401 || error.code === 'workspace_not_found')
  );
}

/** Reports whether the failure means this person can no longer see the workspace's team at all. */
export function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 403 || error.status === 401)
  );
}

/** Turns a failed member request into one plain message, and says whether the list should be reloaded. */
export function describeMemberFailure(error: unknown): MemberFailure {
  if (!(error instanceof ApiError)) {
    return { message: MEMBERS_COPY.networkFailed, refreshed: false };
  }
  switch (error.code) {
    case MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT:
      return { message: MEMBERS_COPY.versionConflict, refreshed: true };
    case MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED:
      return { message: MEMBERS_COPY.lastOwner, refreshed: true };
    case 'forbidden':
      return { message: MEMBERS_COPY.forbidden, refreshed: true };
    case 'not_found':
      return { message: MEMBERS_COPY.notFound, refreshed: true };
    case 'idempotency_conflict':
      return { message: MEMBERS_COPY.keyConflict, refreshed: true };
    case 'workspace_not_found':
      return { message: MEMBERS_COPY.deniedDescription, refreshed: false };
    case 'service_unavailable':
      return { message: MEMBERS_COPY.unavailable, refreshed: false };
    default:
      return { message: MEMBERS_COPY.changeFailed, refreshed: false };
  }
}

/** Reports whether the server offers the seller any change on anyone; nothing is offered while writes are off. */
export function hasAnyAction(writesEnabled: boolean, members: readonly ManagedMember[]): boolean {
  return (
    writesEnabled &&
    members.some(
      (member) => member.assignableRoles.length > 0 || (member.canRemove && !member.isCurrent)
    )
  );
}

/** The payload that identifies one intended change, so the same intent keeps the same idempotency key. */
export function toChangePayload(action: PendingMemberAction) {
  return action.kind === 'role'
    ? {
        kind: action.kind,
        memberId: action.member.id,
        version: action.member.version,
        role: action.role,
      }
    : { kind: action.kind, memberId: action.member.id, version: action.member.version };
}

/** Formats the join date the way the lists in the app show dates. */
export function formatJoinedDate(isoDate: string): string {
  return new Date(isoDate).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
