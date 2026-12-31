import { orderCurrencySchema } from '@repo/contracts';

import {
  CHAT_ORDER_REFUSALS,
  CHAT_ORDER_REQUIRED_PERMISSIONS,
  PLACEHOLDER_IDS,
  UUID_PATTERN,
} from './constants';
import type { ChatOrderActor, ChatOrderRefusal } from './types';

// Order-independent, duplicate-free key for a permission set.
function permissionsKey(permissions: readonly string[]): string {
  return [...new Set(permissions)].sort().join(',');
}

// Lowercase ids so the same UUID in any case compares equal.
export function normalizeId(id: string): string {
  return id.toLowerCase();
}

// Reject UUID sentinels that cannot name a saved record.
export function isPlaceholderId(id: string): boolean {
  return PLACEHOLDER_IDS.includes(normalizeId(id));
}

// Return the refusal for an actor that is not ready to start a chat-linked order, or null when ready.
export function checkActorReadiness(actor: ChatOrderActor | null): ChatOrderRefusal | null {
  if (!actor) return CHAT_ORDER_REFUSALS.ACTOR_NOT_READY;
  const blankId = [actor.userId, actor.sessionId, actor.openId].some((id) => !id?.trim());
  if (
    blankId ||
    !actor.client ||
    !UUID_PATTERN.test(actor.workspaceId) ||
    !UUID_PATTERN.test(actor.memberId)
  )
    return CHAT_ORDER_REFUSALS.ACTOR_NOT_READY;
  if (
    !CHAT_ORDER_REQUIRED_PERMISSIONS.every((permission) => actor.permissions.includes(permission))
  )
    return CHAT_ORDER_REFUSALS.PERMISSION_MISSING;
  if (actor.canCreateOrder !== true) return CHAT_ORDER_REFUSALS.WRITE_UNAVAILABLE;
  if (!orderCurrencySchema.safeParse(actor.currency).success)
    return CHAT_ORDER_REFUSALS.CURRENCY_UNAVAILABLE;
  return null;
}

// Fingerprint every actor field that must not change while a launch stays valid (client compared by identity).
export function actorFingerprint(actor: ChatOrderActor): string {
  return JSON.stringify([
    actor.userId,
    actor.sessionId,
    actor.openId,
    normalizeId(actor.workspaceId),
    normalizeId(actor.memberId),
    permissionsKey(actor.permissions),
    actor.currency,
    actor.canCreateOrder,
  ]);
}
