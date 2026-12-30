import { z } from 'zod';

import { WorkspaceRole } from './enums';

/** Error codes only the member-administration endpoints return, in the same `error.code` envelope field. */
export const MEMBER_ADMIN_ERROR_CODES = {
  VERSION_CONFLICT: 'member_version_conflict',
  LAST_OWNER_PROTECTED: 'last_owner_protected',
} as const;

/** The opaque per-member version the roster hands out and a change must send back (compare-and-swap). */
export const MEMBER_VERSION_PATTERN = /^\d{1,20}$/;

export const memberVersionSchema = z.string().regex(MEMBER_VERSION_PATTERN);

const roleSchema = z.enum(WorkspaceRole);

/** One active member as the administration roster shows them, with what the caller may do to them right now. */
export const managedMemberSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  role: roleSchema,
  joinedAt: z.iso.datetime(),
  version: memberVersionSchema,
  isCurrent: z.boolean(),
  assignableRoles: z.array(roleSchema),
  canRemove: z.boolean(),
});
export type ManagedMember = z.infer<typeof managedMemberSchema>;

/**
 * The body of GET /api/workspaces/:workspaceId/members/management. `workspaceId` and `currentMemberId` say
 * which verified scope the answer belongs to. `writesEnabled` is the server's own state of the rollout
 * gate: while it is false no member may carry an affordance, so an interface that trusts this body can
 * never offer a change the server would refuse. The server still rechecks every change.
 */
export const memberManagementResponseSchema = z
  .object({
    workspaceId: z.uuid(),
    currentMemberId: z.uuid(),
    writesEnabled: z.boolean(),
    members: z.array(managedMemberSchema),
  })
  .refine(
    (response) =>
      response.writesEnabled ||
      response.members.every((member) => member.assignableRoles.length === 0 && !member.canRemove),
    { message: 'A roster with writes disabled cannot offer changes.' }
  );
export type MemberManagementResponse = z.infer<typeof memberManagementResponseSchema>;

/** The body of a role change: the new role and the member version the caller last saw. */
export const changeMemberRoleInputSchema = z.strictObject({
  role: roleSchema,
  expectedVersion: memberVersionSchema,
});
export type ChangeMemberRoleInput = z.infer<typeof changeMemberRoleInputSchema>;

/** The body of a removal or leave: the member version the caller last saw. */
export const removeMemberInputSchema = z.strictObject({
  expectedVersion: memberVersionSchema,
});
export type RemoveMemberInput = z.infer<typeof removeMemberInputSchema>;

/** The body of a successful role change; a replayed key returns the first outcome with `replayed: true`. */
export const changeMemberRoleResponseSchema = z.object({
  member: z.object({
    id: z.uuid(),
    role: roleSchema,
    version: memberVersionSchema,
  }),
  previousRole: roleSchema,
  replayed: z.boolean(),
});
export type ChangeMemberRoleResponse = z.infer<typeof changeMemberRoleResponseSchema>;

/** The body of a successful removal (`removed`) or self-leave (`left`). */
export const removeMemberResponseSchema = z.object({
  memberId: z.uuid(),
  outcome: z.enum(['removed', 'left']),
  replayed: z.boolean(),
});
export type RemoveMemberResponse = z.infer<typeof removeMemberResponseSchema>;
