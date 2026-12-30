import type {
  ChangeMemberRoleInput,
  ChangeMemberRoleResponse,
  MemberManagementResponse,
  Permission,
  RemoveMemberInput,
  RemoveMemberResponse,
} from '@repo/contracts';

import type { SessionUserReader, WorkspaceMembershipFinder } from '../../middleware/types';

/** Who acts and under which idempotency key; tenant and member come from the validated session, never the body. */
export type MemberAdminActor = {
  workspaceId: string;
  actorMemberId: string;
  actorUserId: string;
  idempotencyKey: string;
};

/** Who asks for the roster: the authenticated user and member, and the permissions the request claims, never trusted over the stored role. */
export type MemberRosterRequest = {
  workspaceId: string;
  actorMemberId: string;
  actorUserId: string;
  permissions: readonly Permission[];
  /** The rollout gate's state; while off the roster reports it and offers no change. */
  writesEnabled: boolean;
};

export type ChangeMemberRoleRequest = MemberAdminActor & {
  targetMemberId: string;
  input: ChangeMemberRoleInput;
};

export type RemoveMemberRequest = MemberAdminActor & {
  targetMemberId: string;
  input: RemoveMemberInput;
};

export type MemberRosterReader = (
  request: MemberRosterRequest
) => Promise<MemberManagementResponse>;
export type MemberRoleChanger = (
  request: ChangeMemberRoleRequest
) => Promise<ChangeMemberRoleResponse>;
export type MemberRemover = (request: RemoveMemberRequest) => Promise<RemoveMemberResponse>;

export type WorkspaceMemberRoutesDependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readMemberRoster: MemberRosterReader;
  changeMemberRole: MemberRoleChanger;
  removeMember: MemberRemover;
  /** The member-administration rollout gate: while off, nothing is written. */
  writesEnabled: boolean;
};
