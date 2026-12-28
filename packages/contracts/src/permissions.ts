import { WorkspaceRole } from './enums';

/** Every permission a route can require; code checks these, never a role name (docs/unified-inbox/08 §1). */
export const PERMISSIONS = [
  'inbox.read',
  'products.read',
  'products.write',
  'inbox.reply',
  'customers.write',
  'customers.erase',
  'orders.read',
  'orders.create',
  'orders.priceOverride',
  'orders.recordPayment',
  'orders.recordRefund',
  'quickReplies.manage',
  'members.view',
  'members.invite',
  'members.manage',
  'channels.manage',
  'workspace.settings',
  'plan.view',
  'plan.purchase',
  'workspace.owner',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const AGENT_PERMISSIONS: readonly Permission[] = [
  'inbox.read',
  'products.read',
  'inbox.reply',
  'customers.write',
  'orders.read',
  'orders.create',
  'orders.recordPayment',
  'members.view',
  'plan.view',
];

const MODERATOR_PERMISSIONS: readonly Permission[] = [...AGENT_PERMISSIONS, 'quickReplies.manage'];

const ADMIN_PERMISSIONS: readonly Permission[] = [
  ...MODERATOR_PERMISSIONS,
  'products.write',
  'orders.priceOverride',
  'orders.recordRefund',
  'customers.erase',
  'members.invite',
  'members.manage',
  'channels.manage',
  'workspace.settings',
  'plan.purchase',
];

/** The role to permission matrix (docs/unified-inbox/08 §1.1); the only place a role maps to permissions. */
export const ROLE_PERMISSIONS: Readonly<Record<WorkspaceRole, readonly Permission[]>> = {
  [WorkspaceRole.OWNER]: [...ADMIN_PERMISSIONS, 'workspace.owner'],
  [WorkspaceRole.ADMIN]: ADMIN_PERMISSIONS,
  [WorkspaceRole.MODERATOR]: MODERATOR_PERMISSIONS,
  [WorkspaceRole.AGENT]: AGENT_PERMISSIONS,
};

/** Roles an actor may assign to someone else (docs/unified-inbox/08 §1.2). */
const ASSIGNABLE_ROLES: Readonly<Record<WorkspaceRole, readonly WorkspaceRole[]>> = {
  [WorkspaceRole.OWNER]: [
    WorkspaceRole.OWNER,
    WorkspaceRole.ADMIN,
    WorkspaceRole.MODERATOR,
    WorkspaceRole.AGENT,
  ],
  [WorkspaceRole.ADMIN]: [WorkspaceRole.MODERATOR, WorkspaceRole.AGENT],
  [WorkspaceRole.MODERATOR]: [],
  [WorkspaceRole.AGENT]: [],
};

/** Reports whether a workspace role is one of the known role values. */
export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return Object.values(WorkspaceRole).includes(value as WorkspaceRole);
}

/** Lists the permissions granted to a role, as a new array safe for the caller to keep. */
export function permissionsForRole(role: WorkspaceRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

/** Reports whether a role has a permission. */
export function roleHasPermission(role: WorkspaceRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Reports whether the actor may give the target role to another member or invitee. */
export function canAssignRole(actorRole: WorkspaceRole, targetRole: WorkspaceRole): boolean {
  return ASSIGNABLE_ROLES[actorRole].includes(targetRole);
}

/** Reports whether the actor may change or remove a member who currently holds the given role. */
export function canManageMember(
  actorRole: WorkspaceRole,
  currentMemberRole: WorkspaceRole
): boolean {
  return (
    roleHasPermission(actorRole, 'members.manage') && canAssignRole(actorRole, currentMemberRole)
  );
}

/** Reports whether the actor may move a member from their current role to a new one. */
export function canChangeMemberRole(
  actorRole: WorkspaceRole,
  currentMemberRole: WorkspaceRole,
  newRole: WorkspaceRole
): boolean {
  return canManageMember(actorRole, currentMemberRole) && canAssignRole(actorRole, newRole);
}
