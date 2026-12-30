import {
  assertOrderStatusTransition,
  ORDER_FULFILMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUSES,
  OrderDomainError,
  orderListItemSchema,
  type OrderStates,
} from '@repo/contracts';

import {
  QUICK_EDIT_ACTION_IDS,
  QUICK_EDIT_ACTION_LABELS,
  QUICK_EDIT_READ_PERMISSION,
  QUICK_EDIT_REQUIRED_PERMISSION,
} from './constants';
import type {
  QuickEditActionId,
  QuickEditIntent,
  QuickEditOrderRow,
  QuickEditRequest,
  QuickEditScope,
  QuickEditSelection,
  QuickEditTarget,
} from './types';

/** Runs one contract guard and reports whether it accepts the move; only the guard's own refusal counts as a no. */
function guardAccepts(check: () => void): boolean {
  try {
    check();
    return true;
  } catch (error) {
    if (error instanceof OrderDomainError) {
      return false;
    }
    throw error;
  }
}

/** Whether each step is open from the states; the same contract guards as the order detail steps decide it. */
const QUICK_EDIT_STATE_RULES: Record<QuickEditActionId, (states: OrderStates) => boolean> = {
  confirm: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'confirmed')),
  process: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'processing')),
  cancel: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'cancelled')),
};

/** True when a value is a non-empty string, so an incomplete session or workspace never passes. */
function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** True when the scope names a user and a workspace and the member may read orders; a missing or half-loaded session fails here. */
export function hasQuickEditScope(
  scope: QuickEditScope | null | undefined
): scope is QuickEditScope {
  return (
    !!scope &&
    isFilled(scope.userId) &&
    isFilled(scope.workspaceId) &&
    scope.permissions.includes(QUICK_EDIT_READ_PERMISSION)
  );
}

/** The selected row must have the real canonical list identity and timestamp, even for open-detail. */
export function hasQuickEditRowIdentity(row: QuickEditOrderRow): boolean {
  return (
    orderListItemSchema.shape.id.safeParse(row.id).success &&
    orderListItemSchema.shape.orderNumber.safeParse(row.orderNumber).success &&
    orderListItemSchema.shape.updatedAt.safeParse(row.updatedAt).success
  );
}

/** True when every state on the row is one this build knows; an unknown value must never reach a guard. */
export function hasKnownOrderStates(row: QuickEditOrderRow): boolean {
  return (
    (ORDER_STATUSES as readonly string[]).includes(row.status) &&
    (ORDER_FULFILMENT_STATUSES as readonly string[]).includes(row.fulfilmentStatus) &&
    (ORDER_RETURN_STATUSES as readonly string[]).includes(row.returnStatus)
  );
}

/** Picks the steps the row's states allow for this member; anything doubtful leaves only open-detail and close. */
export function selectQuickEditActions(
  scope: QuickEditScope,
  row: QuickEditOrderRow
): QuickEditSelection {
  if (!hasQuickEditScope(scope) || !scope.permissions.includes(QUICK_EDIT_REQUIRED_PERMISSION)) {
    return { kind: 'detailOnly', reason: 'noPermission' };
  }
  if (!hasQuickEditRowIdentity(row)) {
    return { kind: 'detailOnly', reason: 'invalidRow' };
  }
  if (!hasKnownOrderStates(row)) {
    return { kind: 'detailOnly', reason: 'unknownState' };
  }
  const actions = QUICK_EDIT_ACTION_IDS.filter((id) => QUICK_EDIT_STATE_RULES[id](row)).map(
    (id) => ({
      id,
      label: QUICK_EDIT_ACTION_LABELS[id],
      destructive: id === 'cancel',
    })
  );
  return actions.length > 0
    ? { kind: 'actions', actions }
    : { kind: 'detailOnly', reason: 'noActions' };
}

/** One stable key for a permission list, whatever its order. */
function toPermissionKey(scope: QuickEditScope): string {
  return [...scope.permissions].sort().join(',');
}

/** Records the scope and row a menu is opened for, so a later press can be checked against what is live. */
export function buildQuickEditTarget(
  scope: QuickEditScope,
  row: QuickEditOrderRow
): QuickEditTarget {
  return {
    userId: scope.userId,
    workspaceId: scope.workspaceId,
    permissionKey: toPermissionKey(scope),
    orderId: row.id,
    status: row.status,
    fulfilmentStatus: row.fulfilmentStatus,
    returnStatus: row.returnStatus,
    updatedAt: row.updatedAt,
  };
}

/** True only while the live scope and row are exactly the ones the menu was opened for. */
export function isQuickEditTargetCurrent(
  target: QuickEditTarget,
  scope: QuickEditScope | null | undefined,
  row: QuickEditOrderRow
): boolean {
  return (
    hasQuickEditScope(scope) &&
    hasQuickEditRowIdentity(row) &&
    target.userId === scope.userId &&
    target.workspaceId === scope.workspaceId &&
    target.permissionKey === toPermissionKey(scope) &&
    target.orderId === row.id &&
    target.status === row.status &&
    target.fulfilmentStatus === row.fulfilmentStatus &&
    target.returnStatus === row.returnStatus &&
    target.updatedAt === row.updatedAt
  );
}

/**
 * Turns a press into an intent, or null when it must be dropped: the scope, permissions or row moved on, the member
 * lost any permission, or the live states no longer allow the step. Open-detail needs only a current target.
 */
export function resolveQuickEditIntent(
  request: QuickEditRequest,
  target: QuickEditTarget,
  scope: QuickEditScope | null | undefined,
  row: QuickEditOrderRow
): QuickEditIntent | null {
  if (!hasQuickEditScope(scope) || !isQuickEditTargetCurrent(target, scope, row)) {
    return null;
  }
  if (request.kind === 'detail') {
    return { kind: 'openDetail', target };
  }
  const selection = selectQuickEditActions(scope, row);
  if (selection.kind !== 'actions' || !selection.actions.some((a) => a.id === request.actionId)) {
    return null;
  }
  if (request.actionId === 'cancel') {
    return { kind: 'requestCancel', actionId: 'cancel', confirmation: 'required', target };
  }
  return { kind: 'applyAction', actionId: request.actionId, target };
}
