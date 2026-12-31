import type { Permission, ReadinessOverall, WorkspaceWriteCapabilities } from '@repo/contracts';

import {
  OVERVIEW_DESTINATIONS,
  OVERVIEW_NATIVE_CONNECTIVITY_PROVEN,
  OVERVIEW_QUERY_KEY,
  OVERVIEW_READINESS_PERMISSION,
  OVERVIEW_STRINGS,
} from './constants';
import type { CapabilityRow, OverviewDestination } from './types';

/** Builds a query key from the authorization scope, this mounted view and the read it names, so no result is reused across them. */
export function overviewKey(scopeKey: string, mountId: string, read: 'capabilities' | 'readiness') {
  return [OVERVIEW_QUERY_KEY, scopeKey, mountId, read] as const;
}

/** The prefix that selects every Overview read of one authorization scope and view. */
export function overviewScopePrefix(scopeKey: string, mountId: string) {
  return [OVERVIEW_QUERY_KEY, scopeKey, mountId] as const;
}

/** Reports whether the permission set may ask for setup readiness; the server still decides. */
export function canReadReadiness(permissions: readonly Permission[]): boolean {
  return permissions.includes(OVERVIEW_READINESS_PERMISSION);
}

/** Keeps the destinations the permission set grants, in their fixed order. */
export function permittedDestinations(permissions: readonly Permission[]): OverviewDestination[] {
  return OVERVIEW_DESTINATIONS.filter(({ permission }) => permissions.includes(permission));
}

/** Reports whether the private Overview panels may be mounted: always on web, and on a device only once its connectivity is proven. */
export function isPrivateOverviewAvailable(
  platform: string,
  nativeProven: boolean = OVERVIEW_NATIVE_CONNECTIVITY_PROVEN
): boolean {
  return platform === 'web' || nativeProven;
}

/** Reports whether two workspace ids name the same business; ids are compared without regard to letter case. */
export function isSameWorkspaceId(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Reports whether two permission sets hold exactly the same permissions, in any order. */
export function samePermissions(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && [...leftSet].every((value) => rightSet.has(value));
}

/** Turns the write capabilities into the rows shown, in a fixed order. */
export function capabilityRows(capabilities: WorkspaceWriteCapabilities): CapabilityRow[] {
  return [
    {
      key: 'createOrder',
      label: OVERVIEW_STRINGS.capabilityCreateOrder,
      available: capabilities.canCreateOrder,
    },
    {
      key: 'createProduct',
      label: OVERVIEW_STRINGS.capabilityCreateProduct,
      available: capabilities.canCreateProduct,
    },
    {
      key: 'adjustStock',
      label: OVERVIEW_STRINGS.capabilityAdjustStock,
      available: capabilities.canAdjustStock,
    },
  ];
}

/** Formats a server timestamp in the business's timezone; a timezone the runtime does not know falls back to UTC, and a bad timestamp to a plain notice. */
export function formatCheckedAt(isoTimestamp: string, timeZone: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return OVERVIEW_STRINGS.timeUnknown;
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat('en-IN', { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-IN', { ...options, timeZone: 'UTC' }).format(date);
  }
}

/** Says in plain words what the readiness verdict does and does not prove. */
export function describeReadinessVerdict(overall: ReadinessOverall): string {
  switch (overall) {
    case 'attention':
      return OVERVIEW_STRINGS.readinessAttention;
    case 'local_checks_passed':
      return OVERVIEW_STRINGS.readinessLocalPassed;
    case 'ready':
      return OVERVIEW_STRINGS.readinessReady;
  }
}

/** Builds the identity of one authorized visit: user, session, client, workspace and the exact permission set. */
export function buildOverviewScopeKey(parts: {
  userId: string;
  sessionId: string;
  sessionUserId: string;
  clientRevision: number;
  workspaceId: string;
  permissions: readonly string[];
}): string {
  return JSON.stringify([
    parts.userId,
    parts.sessionId,
    parts.sessionUserId,
    parts.clientRevision,
    parts.workspaceId,
    [...parts.permissions].sort(),
  ]);
}
