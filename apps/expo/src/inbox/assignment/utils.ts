import { ApiError } from '@repo/api-client';
import type { WorkspaceMember } from '@repo/contracts';

import {
  ASSIGNABLE_MEMBERS_QUERY_ROOT,
  ASSIGNMENT_API_ERRORS,
  ASSIGNMENT_QUERY_ROOT,
  ROLE_LABELS,
} from './constants';
import { AssignmentResponseMismatch } from './errors';
import { assignmentStrings } from './strings';
import type { AssigneeRow, AssignmentKeyParts } from './types';

// Builds the cache key of one conversation's assignment for one sheet instance; the access scope and instance keep sessions, clients and visits apart.
export function assignmentQueryKey({
  scopeKey,
  instance,
  workspaceId,
  conversationId,
}: AssignmentKeyParts) {
  return [ASSIGNMENT_QUERY_ROOT, scopeKey, instance, workspaceId, conversationId] as const;
}

// Builds the cache key of a workspace's assignable members for one sheet instance.
export function assignableMembersQueryKey({ scopeKey, instance, workspaceId }: AssignmentKeyParts) {
  return [ASSIGNABLE_MEMBERS_QUERY_ROOT, scopeKey, instance, workspaceId] as const;
}

// Lists the choices in order: unassigned, the signed-in member, the rest by name, and a former member only when they still hold the conversation.
export function buildAssigneeRows(
  members: readonly WorkspaceMember[],
  assigneeMemberId: string | null,
  currentMemberId: string
): AssigneeRow[] {
  const rows: AssigneeRow[] = [
    {
      key: 'unassigned',
      memberId: null,
      title: assignmentStrings.unassignedTitle,
      subtitle: assignmentStrings.unassignedSubtitle,
      selected: assigneeMemberId === null,
      isUnavailable: false,
    },
  ];
  const ordered = [...members].sort((left, right) => {
    if (left.id === currentMemberId) return -1;
    if (right.id === currentMemberId) return 1;
    return left.displayName.localeCompare(right.displayName);
  });
  for (const member of ordered) {
    rows.push({
      key: member.id,
      memberId: member.id,
      title: member.displayName,
      subtitle:
        member.id === currentMemberId
          ? `${assignmentStrings.youSuffix}, ${ROLE_LABELS[member.role]}`
          : ROLE_LABELS[member.role],
      selected: member.id === assigneeMemberId,
      isUnavailable: false,
    });
  }
  if (assigneeMemberId !== null && !members.some((member) => member.id === assigneeMemberId)) {
    rows.push({
      key: assigneeMemberId,
      memberId: assigneeMemberId,
      title: assignmentStrings.unavailableTitle,
      subtitle: assignmentStrings.unavailableSubtitle,
      selected: true,
      isUnavailable: true,
    });
  }
  return rows;
}

// Turns a failed load or change into one plain sentence; unknown failures read as a retryable save problem.
export function describeAssignmentError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case ASSIGNMENT_API_ERRORS.CONFLICT:
        return assignmentStrings.conflict;
      case ASSIGNMENT_API_ERRORS.ASSIGNEE_UNAVAILABLE:
        return assignmentStrings.assigneeUnavailable;
      case ASSIGNMENT_API_ERRORS.FORBIDDEN:
        return assignmentStrings.forbidden;
      case ASSIGNMENT_API_ERRORS.CONVERSATION_NOT_FOUND:
        return assignmentStrings.notFound;
    }
  }
  if (error instanceof AssignmentResponseMismatch) return assignmentStrings.responseMismatch;
  return assignmentStrings.saveFailed;
}
