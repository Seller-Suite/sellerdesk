import { isWorkspaceRole, ROLE_PERMISSIONS, type Permission } from '@repo/contracts';

// Returns the permissions a stored role grants, narrowed to the ones the caller claimed; an unknown role grants nothing.
// NOTE: same rule as the inventory module's helper (#82); fold both into one shared function at integration.
export function effectivePermissions(
  storedRole: unknown,
  claimed: readonly Permission[]
): Permission[] {
  if (!isWorkspaceRole(storedRole)) return [];
  return ROLE_PERMISSIONS[storedRole].filter((permission) => claimed.includes(permission));
}
