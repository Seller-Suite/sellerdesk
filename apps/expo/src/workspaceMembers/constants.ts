import { WorkspaceRole, type Permission } from '@repo/contracts';

/** The permission the team list requires; the server still decides every read and change. */
export const MEMBERS_VIEW_PERMISSION: Permission = 'members.view';

/** First part of the query key of a member roster; the authorization scope and the mounted view follow. */
export const MEMBER_MANAGEMENT_QUERY_KEY = 'workspace-member-management';

/** How a role is named on screen. */
export const ROLE_LABELS: Readonly<Record<WorkspaceRole, string>> = {
  [WorkspaceRole.OWNER]: 'Owner',
  [WorkspaceRole.ADMIN]: 'Admin',
  [WorkspaceRole.MODERATOR]: 'Moderator',
  [WorkspaceRole.AGENT]: 'Agent',
};

/** What each role can do, in the words used when confirming a role change (docs/unified-inbox/08 §1). */
export const ROLE_SUMMARIES: Readonly<Record<WorkspaceRole, string>> = {
  [WorkspaceRole.OWNER]: 'full control of the workspace, including making other owners',
  [WorkspaceRole.ADMIN]: 'running the workspace day to day, including members up to moderator',
  [WorkspaceRole.MODERATOR]: 'handling conversations and managing shared quick replies',
  [WorkspaceRole.AGENT]: 'handling conversations and customer details',
};

export const MEMBERS_COPY = {
  title: 'Team members',
  subtitle: 'Who can work in this workspace, and what they can do.',
  loadingLabel: 'Loading team members',
  readUnavailable: 'Team access is unavailable while this connection or screen is not active.',
  emptyTitle: 'No team members to show',
  emptyDescription: 'There are no members to show for this workspace.',
  you: 'You',
  joined: 'Joined',
  retry: 'Try again',
  refresh: 'Refresh list',
  cancel: 'Cancel',
  saving: 'Saving…',
  leave: 'Leave workspace',
  remove: 'Remove',
  makeRolePrefix: 'Make',
  readOnlyHint: 'Only owners and admins can change roles or remove members.',
  writesDisabledHint: 'Changing members is not available yet. You can see the team here.',
  roleChangeTitle: 'Change role?',
  roleChangeConfirm: 'Change role',
  removeTitle: 'Remove this member?',
  removeConfirm: 'Remove member',
  leaveTitle: 'Leave this workspace?',
  leaveConfirm: 'Leave now',
  removeConsequence:
    'They lose access to this workspace immediately. Their past activity stays in the history.',
  leaveConsequence:
    'You lose access to this workspace immediately and can only return if someone adds you again.',
  roleChanged: 'Role updated.',
  roleOnlyHint:
    'Only roles the server allows can be changed here. Ownership and removal are unavailable.',
  roleOutcomeUnknown:
    'We couldn’t confirm whether the role changed. Refresh the team list before trying again.',
  memberRemoved: 'Member removed.',
  memberLeft: 'You left the workspace.',
  leftDescription: 'You no longer have access to this team. Switch workspace to keep working.',
  deniedTitle: 'You can’t view the team',
  deniedDescription:
    'You are no longer a member of this workspace, or you don’t have access to its team.',
  loadFailed: 'We couldn’t load the team. Check your connection and try again.',
  changeFailed: 'We couldn’t save that change. Try again.',
  networkFailed: 'We couldn’t reach SellerDesk. Check your connection and try again.',
  forbidden: 'You don’t have permission to do that.',
  versionConflict:
    'This member changed while you were looking. The list is up to date now. Review it and try again.',
  lastOwner: 'A workspace must keep at least one owner. Make someone else an owner first.',
  keyConflict:
    'That request was already used for a different change. Refresh the list and try again.',
  notFound: 'That member is no longer in this workspace. The list is up to date now.',
  unavailable: 'Changing members is not available yet.',
} as const;
