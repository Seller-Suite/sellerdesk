import { ApiError } from '@repo/api-client';

import type { OrderErrorView } from '../types';
import { ERASURE_IMPACT_STRINGS, ERASURE_REVIEW_PERMISSION } from './constants';
import type { CustomerPrivacyTarget } from './types';

/** Whether the member holds the privacy permission; without it nothing is requested or shown. */
export function canReviewErasureImpact(permissions: CustomerPrivacyTarget['permissions']): boolean {
  return permissions.includes(ERASURE_REVIEW_PERMISSION);
}

/**
 * Whether the target names a user, a session that belongs to that same user, a workspace and a customer;
 * an incomplete or incoherent target never reads.
 */
export function isPrivacyTargetComplete({
  userId,
  sessionId,
  sessionUserId,
  workspaceId,
  customerId,
  actorProof,
}: CustomerPrivacyTarget): boolean {
  return (
    [userId, sessionId, sessionUserId, workspaceId, customerId].every(
      (value) => value.trim().length > 0
    ) &&
    sessionUserId === userId &&
    (!actorProof ||
      (actorProof.memberId.trim().length > 0 &&
        Number.isSafeInteger(actorProof.epoch) &&
        actorProof.epoch > 0))
  );
}

/**
 * One string naming the whole authenticated visit: user, session, the API client's revision, workspace,
 * permission set and customer. Any change starts a fresh visit that shares nothing with the last.
 */
export function buildErasureScopeKey(
  { userId, sessionId, workspaceId, permissions, customerId, actorProof }: CustomerPrivacyTarget,
  clientRevision: number
): string {
  return JSON.stringify([
    userId,
    sessionId,
    clientRevision,
    workspaceId,
    [...permissions].sort(),
    customerId,
    ...(actorProof ? [actorProof.memberId, actorProof.epoch] : []),
  ]);
}

/** Reduces a failed read to plain words under its category, never echoing server text or identifiers. */
export function toErasureImpactErrorView(error: unknown): OrderErrorView {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return { kind: 'unauthorized', message: ERASURE_IMPACT_STRINGS.unauthorized, fields: {} };
    }
    if (error.status === 403) {
      return { kind: 'forbidden', message: ERASURE_IMPACT_STRINGS.forbidden, fields: {} };
    }
    if (error.status === 404) {
      return { kind: 'notFound', message: ERASURE_IMPACT_STRINGS.notFound, fields: {} };
    }
    return { kind: 'unknown', message: ERASURE_IMPACT_STRINGS.unknown, fields: {} };
  }
  return error instanceof TypeError
    ? { kind: 'network', message: ERASURE_IMPACT_STRINGS.network, fields: {} }
    : { kind: 'unknown', message: ERASURE_IMPACT_STRINGS.unknown, fields: {} };
}
