import { z } from 'zod';

import { WorkspaceRole } from './enums';
import { workspaceMemberSchema } from './inbox';
import { roleHasPermission, type Permission } from './permissions';

/** The existing permission that lets a member change who handles a conversation; no new permission is invented (docs/unified-inbox/08 §1.1). */
export const INBOX_ASSIGNMENT_CHANGE_PERMISSION = 'inbox.reply' satisfies Permission;

/** The permission a member's role must hold to receive conversations. */
export const INBOX_ASSIGNEE_ELIGIBILITY_PERMISSION = 'inbox.read' satisfies Permission;

/** Reports whether a caller's permission list allows assigning or unassigning conversations. */
export function canChangeConversationAssignment(permissions: readonly Permission[]): boolean {
  return permissions.includes(INBOX_ASSIGNMENT_CHANGE_PERMISSION);
}

/** Reports whether a member with this role may be given a conversation; the server and the selection sheet share this rule. */
export function isAssignableMemberRole(role: WorkspaceRole): boolean {
  return roleHasPermission(role, INBOX_ASSIGNEE_ELIGIBILITY_PERMISSION);
}

/**
 * Current handler of a conversation and the revision of that handler. `assignmentRevision` moves by exactly
 * one each time the handler changes (and never otherwise), so a client can tell a changed handler from an
 * unchanged one even when the handler id is the same again after an A to B to A change.
 */
export const conversationAssignmentSchema = z.strictObject({
  conversationId: z.uuid(),
  assigneeMemberId: z.uuid().nullable(),
  assignmentRevision: z.int().nonnegative(),
});
export type ConversationAssignment = z.infer<typeof conversationAssignmentSchema>;

/**
 * The body of PUT .../conversations/:conversationId/assignee.
 * `expectedAssignmentRevision` is the revision the caller saw; the server refuses a stale view, including one
 * whose handler id happens to match again.
 */
export const assignConversationInputSchema = z.strictObject({
  assigneeMemberId: z.uuid().nullable(),
  expectedAssignmentRevision: z.int().nonnegative(),
});
export type AssignConversationInput = z.infer<typeof assignConversationInputSchema>;

/** The result of a successful assignment change; `changed` is false when the conversation already had the requested handler. */
export const assignConversationResultSchema = z.strictObject({
  ...conversationAssignmentSchema.shape,
  changed: z.boolean(),
});
export type AssignConversationResult = z.infer<typeof assignConversationResultSchema>;

/**
 * Reports whether a change result answers exactly the request that was sent: the same conversation, the handler that was asked for,
 * and a revision that fits the outcome. A change moves the revision by exactly one from the revision the caller expected; a no-op
 * reports the stored revision, which cannot be older than the one the caller saw.
 */
export function isAssignmentResultForRequest(
  request: { conversationId: string } & AssignConversationInput,
  result: AssignConversationResult
): boolean {
  const lower = (value: string | null) => (value === null ? null : value.toLowerCase());
  if (lower(result.conversationId) !== lower(request.conversationId)) return false;
  if (lower(result.assigneeMemberId) !== lower(request.assigneeMemberId)) return false;
  return result.changed
    ? result.assignmentRevision === request.expectedAssignmentRevision + 1
    : result.assignmentRevision >= request.expectedAssignmentRevision;
}

/** The body of GET /api/workspaces/:workspaceId/members, which the selection sheet reads to list who can be assigned. */
export const workspaceMembersResponseSchema = z.object({
  members: z.array(workspaceMemberSchema),
});
export type WorkspaceMembersResponse = z.infer<typeof workspaceMembersResponseSchema>;

/** Staged request: a caller's expected member may only narrow server authority. */
export const actorBoundAssignmentRequestSchema = z.strictObject({
  expectedMemberId: z.uuid(),
});

export const actorBoundAssignmentChangeRequestSchema = assignConversationInputSchema.extend(
  actorBoundAssignmentRequestSchema.shape
);

const assignmentActorSchema = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.uuid(),
});

/** Every private success independently attests the actual server actor and requested scope. */
export const actorBoundAssignmentResponseSchema = assignmentActorSchema.extend({
  assignment: conversationAssignmentSchema,
});

export const actorBoundAssignmentRosterResponseSchema = assignmentActorSchema.extend({
  conversationId: z.uuid(),
  members: z.array(z.strictObject(workspaceMemberSchema.shape)),
});

export const actorBoundAssignmentChangeResponseSchema = assignmentActorSchema.extend({
  result: assignConversationResultSchema,
});
