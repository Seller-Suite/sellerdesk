import { WorkspaceRole } from '../src/enums';
import {
  canAssignRole,
  canChangeMemberRole,
  canManageMember,
  isWorkspaceRole,
  PERMISSIONS,
  permissionsForRole,
  roleHasPermission,
  ROLE_PERMISSIONS,
  type Permission,
} from '../src/permissions';

const { OWNER, ADMIN, MODERATOR, AGENT } = WorkspaceRole;
const ROLES = [OWNER, ADMIN, MODERATOR, AGENT];

// Mirrors docs/unified-inbox/08 §1.1; a change to the real matrix must change this table too.
const EXPECTED: Record<Permission, WorkspaceRole[]> = {
  'inbox.read': [OWNER, ADMIN, MODERATOR, AGENT],
  'products.read': [OWNER, ADMIN, MODERATOR, AGENT],
  'products.write': [OWNER, ADMIN],
  'inbox.reply': [OWNER, ADMIN, MODERATOR, AGENT],
  'customers.write': [OWNER, ADMIN, MODERATOR, AGENT],
  'customers.erase': [OWNER, ADMIN],
  'orders.read': [OWNER, ADMIN, MODERATOR, AGENT],
  'orders.create': [OWNER, ADMIN, MODERATOR, AGENT],
  'orders.priceOverride': [OWNER, ADMIN],
  // Recording money received follows the order-creating roles; refunds move money out, so owner and admin only.
  'orders.recordPayment': [OWNER, ADMIN, MODERATOR, AGENT],
  'orders.recordRefund': [OWNER, ADMIN],
  'quickReplies.manage': [OWNER, ADMIN, MODERATOR],
  'members.view': [OWNER, ADMIN, MODERATOR, AGENT],
  'members.invite': [OWNER, ADMIN],
  'members.manage': [OWNER, ADMIN],
  'channels.manage': [OWNER, ADMIN],
  'workspace.settings': [OWNER, ADMIN],
  'plan.view': [OWNER, ADMIN, MODERATOR, AGENT],
  'plan.purchase': [OWNER, ADMIN],
  'workspace.owner': [OWNER],
};

describe('permission matrix', () => {
  it('covers every registered permission', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...PERMISSIONS].sort());
  });

  it.each(PERMISSIONS.flatMap((permission) => ROLES.map((role) => [permission, role] as const)))(
    '%s for %s matches the documented matrix',
    (permission, role) => {
      expect(roleHasPermission(role, permission)).toBe(EXPECTED[permission].includes(role));
    }
  );

  it.each(ROLES)('lists exactly the documented permissions for %s', (role) => {
    const expected = PERMISSIONS.filter((permission) => EXPECTED[permission].includes(role));
    expect([...permissionsForRole(role)].sort()).toEqual([...expected].sort());
  });

  it('has no duplicate permission inside any role', () => {
    for (const role of ROLES) {
      expect(new Set(ROLE_PERMISSIONS[role]).size).toBe(ROLE_PERMISSIONS[role].length);
    }
  });

  it('returns a copy so callers cannot change the matrix', () => {
    const copy = permissionsForRole(AGENT);
    copy.push('workspace.owner');
    expect(roleHasPermission(AGENT, 'workspace.owner')).toBe(false);
  });
});

describe('isWorkspaceRole', () => {
  it.each(ROLES)('accepts %s', (role) => {
    expect(isWorkspaceRole(role)).toBe(true);
  });

  it.each(['superuser', '', 'OWNER', null, undefined, 1])('rejects %p', (value) => {
    expect(isWorkspaceRole(value)).toBe(false);
  });
});

describe('role assignment rules (08 §1.2)', () => {
  it('lets an owner assign every role', () => {
    for (const role of ROLES) expect(canAssignRole(OWNER, role)).toBe(true);
  });

  it('lets an admin assign only moderator and agent', () => {
    expect(canAssignRole(ADMIN, MODERATOR)).toBe(true);
    expect(canAssignRole(ADMIN, AGENT)).toBe(true);
    expect(canAssignRole(ADMIN, ADMIN)).toBe(false);
    expect(canAssignRole(ADMIN, OWNER)).toBe(false);
  });

  it.each([MODERATOR, AGENT])('lets a %s assign nothing', (actor) => {
    for (const role of ROLES) expect(canAssignRole(actor, role)).toBe(false);
  });

  it('lets an owner manage anyone', () => {
    for (const role of ROLES) expect(canManageMember(OWNER, role)).toBe(true);
  });

  it('lets an admin manage only moderators and agents', () => {
    expect(canManageMember(ADMIN, MODERATOR)).toBe(true);
    expect(canManageMember(ADMIN, AGENT)).toBe(true);
    expect(canManageMember(ADMIN, ADMIN)).toBe(false);
    expect(canManageMember(ADMIN, OWNER)).toBe(false);
  });

  it.each([MODERATOR, AGENT])('stops a %s managing anyone', (actor) => {
    for (const role of ROLES) expect(canManageMember(actor, role)).toBe(false);
  });

  it('lets an owner make another owner', () => {
    expect(canChangeMemberRole(OWNER, AGENT, OWNER)).toBe(true);
  });

  it('stops an admin promoting a member to admin or owner', () => {
    expect(canChangeMemberRole(ADMIN, AGENT, ADMIN)).toBe(false);
    expect(canChangeMemberRole(ADMIN, AGENT, OWNER)).toBe(false);
  });

  it('stops an admin changing another admin or an owner, even to a lower role', () => {
    expect(canChangeMemberRole(ADMIN, ADMIN, AGENT)).toBe(false);
    expect(canChangeMemberRole(ADMIN, OWNER, AGENT)).toBe(false);
  });

  it('lets an admin move a moderator to agent and back', () => {
    expect(canChangeMemberRole(ADMIN, MODERATOR, AGENT)).toBe(true);
    expect(canChangeMemberRole(ADMIN, AGENT, MODERATOR)).toBe(true);
  });
});
