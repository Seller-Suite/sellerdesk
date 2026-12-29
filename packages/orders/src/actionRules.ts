import {
  assertFulfilmentStatusTransition,
  assertOrderStatusTransition,
  assertReturnStatusTransition,
  OrderDomainError,
  ORDER_TERMINAL_STATUSES,
  type OrderStates,
  type OrderStatus,
  type Permission,
} from '@repo/contracts';

import {
  ORDER_ACTION_GROUPS,
  ORDER_ACTION_PERMISSIONS,
  LEDGER_ENTRY_PERMISSIONS,
} from './constants';
import type {
  AvailableOrderAction,
  LedgerEntryAvailability,
  LedgerEntryKind,
  OrderActionId,
} from './types';

/** The order fields the rules read: its three states and the money position from the payment summary. */
export type OrderActionSubject = OrderStates & {
  payment: { netPaidMinor: number; remainingMinor: number };
};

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

/** True when the member's permissions include the one given. */
export function hasPermission(permissions: readonly Permission[], permission: Permission): boolean {
  return permissions.includes(permission);
}

/**
 * Whether each order step is open from the current states. Contract guards decide the state
 * machine; the extra checks mirror the API's service rules (pack, unpack and ship only from
 * processing, and deliver only from shipped) so the screen never offers a step the server refuses.
 */
const STEP_STATE_RULES: Record<OrderActionId, (states: OrderStates) => boolean> = {
  confirm: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'confirmed')),
  process: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'processing')),
  cancel: (states) => guardAccepts(() => assertOrderStatusTransition(states, 'cancelled')),
  pack: (states) =>
    states.status === 'processing' &&
    guardAccepts(() => assertFulfilmentStatusTransition(states, 'packed')),
  unpack: (states) =>
    states.status === 'processing' &&
    guardAccepts(() => assertFulfilmentStatusTransition(states, 'unfulfilled')),
  ship: (states) =>
    states.status === 'processing' &&
    guardAccepts(() => assertFulfilmentStatusTransition(states, 'shipped')) &&
    guardAccepts(() =>
      assertOrderStatusTransition({ ...states, fulfilmentStatus: 'shipped' }, 'shipped')
    ),
  deliver: (states) =>
    states.status === 'shipped' &&
    guardAccepts(() => assertFulfilmentStatusTransition(states, 'delivered')) &&
    guardAccepts(() =>
      assertOrderStatusTransition({ ...states, fulfilmentStatus: 'delivered' }, 'delivered')
    ),
  returnToOrigin: (states) =>
    states.status === 'shipped' &&
    guardAccepts(() => assertFulfilmentStatusTransition(states, 'rto')),
  requestReturn: (states) => guardAccepts(() => assertReturnStatusTransition(states, 'requested')),
  approveReturn: (states) => guardAccepts(() => assertReturnStatusTransition(states, 'approved')),
  rejectReturn: (states) => guardAccepts(() => assertReturnStatusTransition(states, 'rejected')),
  receiveReturn: (states) => guardAccepts(() => assertReturnStatusTransition(states, 'received')),
  closeReturn: (states) => guardAccepts(() => assertReturnStatusTransition(states, 'closed')),
};

/** The order steps the current states allow, in screen order, each with whether the member may take it. */
export function listAvailableOrderActions(
  states: OrderStates,
  permissions: readonly Permission[]
): AvailableOrderAction[] {
  return ORDER_ACTION_GROUPS.flat()
    .filter((id) => STEP_STATE_RULES[id](states))
    .map((id) => ({
      id,
      permitted: hasPermission(permissions, ORDER_ACTION_PERMISSIONS[id]),
    }));
}

/** Whether a return's inspected goods can be restocked now: only once the return is received. */
export function canRestockReturn(states: OrderStates): boolean {
  return states.returnStatus === 'received';
}

/** True for a cancelled or returned order, which takes no new payment. */
export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return (ORDER_TERMINAL_STATUSES as readonly OrderStatus[]).includes(status);
}

/**
 * Whether a payment or refund can be recorded now. A payment needs money left to collect on an open
 * order; a refund needs money received that has not been refunded, and is allowed on a closed order.
 */
export function getLedgerEntryAvailability(
  subject: OrderActionSubject,
  kind: LedgerEntryKind,
  permissions: readonly Permission[]
): LedgerEntryAvailability {
  const available =
    kind === 'payment'
      ? subject.payment.remainingMinor > 0 && !isTerminalOrderStatus(subject.status)
      : subject.payment.netPaidMinor > 0;
  return {
    available,
    permitted: hasPermission(permissions, LEDGER_ENTRY_PERMISSIONS[kind]),
  };
}
