import { ApiError, RECEIPT_HEALTH_WORKSPACE_MISMATCH } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

import { READINESS_PERMISSION, READINESS_STRINGS } from './constants';
import type { ReadinessErrorView, ReadinessScope } from './types';

/** Whether a member may read readiness at all; without the permission nothing is requested or shown. */
export function canReadReadiness(permissions: readonly Permission[]): boolean {
  return permissions.includes(READINESS_PERMISSION);
}

/** Whether the scope names a user, a session and a workspace; an incomplete scope never reads. */
export function isReadinessScopeComplete({
  userId,
  sessionId,
  workspaceId,
  memberId,
}: ReadinessScope) {
  return userId.length > 0 && sessionId.length > 0 && workspaceId.length > 0 && memberId.length > 0;
}

/**
 * One string naming the user, session, client, workspace, role and permissions a read is made under.
 * Permissions are sorted so only a real change of them changes the key.
 */
export function buildReadinessScopeKey(scope: ReadinessScope): string {
  return JSON.stringify([
    scope.userId,
    scope.sessionId,
    scope.clientRevision,
    scope.workspaceId,
    scope.memberId,
    scope.role,
    [...scope.permissions].sort(),
  ]);
}

/** Whether the server refused the read itself (401, 403 or 404); trying again cannot help. */
export function isReadinessRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && [401, 403, 404].includes(error.status);
}

/** Raised when a snapshot names a workspace other than the one this visit is bound to. */
export class ReadinessBindingError extends Error {
  constructor() {
    super('readiness_workspace_mismatch');
    this.name = 'ReadinessBindingError';
  }
}

/** The staged reader did not attest the exact account and membership of this visit. */
export class ReadinessActorBindingError extends Error {
  constructor() {
    super('readiness_actor_mismatch');
    this.name = 'ReadinessActorBindingError';
  }
}

/** Raised for a snapshot that is not a valid, self-consistent readiness body; it is never shown. */
export class ReadinessInvalidError extends Error {
  constructor() {
    super('readiness_snapshot_invalid');
    this.name = 'ReadinessInvalidError';
  }
}

/** Raised for a result that arrives after its visit ended or was refused; it is dropped, never shown. */
export class ReadinessRetiredError extends Error {
  constructor() {
    super('readiness_visit_retired');
    this.name = 'ReadinessRetiredError';
  }
}

/** Describes a failed read in plain words, and says whether the access itself was refused. */
export function toReadinessErrorView(error: unknown): ReadinessErrorView {
  if (error instanceof ReadinessActorBindingError) {
    return { kind: 'mismatch', message: READINESS_STRINGS.actorMismatchBody, isAccessLost: false };
  }
  if (error instanceof ReadinessBindingError || isMismatch(error)) {
    return { kind: 'mismatch', message: READINESS_STRINGS.mismatchBody, isAccessLost: false };
  }
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
        return {
          kind: 'unauthorized',
          message: READINESS_STRINGS.unauthorizedBody,
          isAccessLost: true,
        };
      case 403:
        return { kind: 'forbidden', message: READINESS_STRINGS.forbiddenBody, isAccessLost: true };
      case 404:
        return { kind: 'notFound', message: READINESS_STRINGS.notFoundBody, isAccessLost: true };
      default:
        return { kind: 'unknown', message: READINESS_STRINGS.unknownBody, isAccessLost: false };
    }
  }
  return error instanceof TypeError
    ? { kind: 'network', message: READINESS_STRINGS.networkBody, isAccessLost: false }
    : { kind: 'unknown', message: READINESS_STRINGS.unknownBody, isAccessLost: false };
}

/** Whether the API client itself rejected a response that named another workspace. */
function isMismatch(error: unknown): boolean {
  return error instanceof ApiError && error.code === RECEIPT_HEALTH_WORKSPACE_MISMATCH;
}

/** Writes a number of seconds as the largest sensible unit, such as "45 s", "12 min" or "3 h". */
export function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86400)} d`;
}

/** Writes an ISO timestamp for a reader in India, with the zone fixed so every device agrees. */
export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
}
