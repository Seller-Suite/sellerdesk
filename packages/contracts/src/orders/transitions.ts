import type { OrderFulfilmentStatus, OrderReturnStatus, OrderStates, OrderStatus } from './types';
import { OrderDomainError } from './errors';

/** Allowed moves of the order status. Cancelled and returned are terminal. */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
};

/** Allowed moves of the fulfilment status. Delivered and rto are terminal. */
export const FULFILMENT_STATUS_TRANSITIONS: Record<
  OrderFulfilmentStatus,
  readonly OrderFulfilmentStatus[]
> = {
  unfulfilled: ['packed'],
  packed: ['unfulfilled', 'shipped'],
  shipped: ['delivered', 'rto'],
  delivered: [],
  rto: [],
};

/** Allowed moves of the return status. Rejected and closed are terminal. */
export const RETURN_STATUS_TRANSITIONS: Record<OrderReturnStatus, readonly OrderReturnStatus[]> = {
  none: ['requested'],
  requested: ['approved', 'rejected'],
  approved: ['received'],
  rejected: [],
  received: ['closed'],
  closed: [],
};

/** Order statuses in which a fulfilment status may be entered. */
export const FULFILMENT_ENTRY_ORDER_STATUSES: Record<
  OrderFulfilmentStatus,
  readonly OrderStatus[]
> = {
  unfulfilled: ['confirmed', 'processing'],
  packed: ['confirmed', 'processing'],
  shipped: ['processing'],
  delivered: ['shipped'],
  rto: ['shipped'],
};

/** Fulfilment statuses an order status requires before it can be entered. A packed order must be unpacked before it is cancelled, so a cancelled order never stays packed. */
export const ORDER_ENTRY_FULFILMENT_STATUSES: Partial<
  Record<OrderStatus, readonly OrderFulfilmentStatus[]>
> = {
  cancelled: ['unfulfilled'],
  shipped: ['shipped'],
  delivered: ['delivered'],
  returned: ['delivered', 'rto'],
};

/** Return statuses an order status requires before it can be entered: goods are back and received, with no automatic restock. */
export const ORDER_ENTRY_RETURN_STATUSES: Partial<
  Record<OrderStatus, readonly OrderReturnStatus[]>
> = {
  returned: ['received', 'closed'],
};

/** Fulfilment statuses in which a customer return can be requested. */
export const RETURN_REQUEST_FULFILMENT_STATUSES: readonly OrderFulfilmentStatus[] = [
  'delivered',
  'rto',
];

/** True when the status table lists `to` as a move from `from`. */
function isAllowedMove<Status extends string>(
  table: Record<Status, readonly Status[]>,
  from: Status,
  to: Status
): boolean {
  return table[from].includes(to);
}

/** Throws when the table forbids the move. */
function assertAllowedMove<Status extends string>(
  table: Record<Status, readonly Status[]>,
  from: Status,
  to: Status,
  label: string
): void {
  if (!isAllowedMove(table, from, to)) {
    throw new OrderDomainError('INVALID_TRANSITION', `${label} cannot move from ${from} to ${to}.`);
  }
}

/** True when the order status may move from `from` to `to`, ignoring the other states. */
export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return isAllowedMove(ORDER_STATUS_TRANSITIONS, from, to);
}

/** True when the fulfilment status may move from `from` to `to`, ignoring the order status. */
export function canTransitionFulfilmentStatus(
  from: OrderFulfilmentStatus,
  to: OrderFulfilmentStatus
): boolean {
  return isAllowedMove(FULFILMENT_STATUS_TRANSITIONS, from, to);
}

/** True when the return status may move from `from` to `to`, ignoring the other states. */
export function canTransitionReturnStatus(from: OrderReturnStatus, to: OrderReturnStatus): boolean {
  return isAllowedMove(RETURN_STATUS_TRANSITIONS, from, to);
}

/** Checks an order status change against its table and the fulfilment and return states it requires. */
export function assertOrderStatusTransition(states: OrderStates, to: OrderStatus): void {
  assertAllowedMove(ORDER_STATUS_TRANSITIONS, states.status, to, 'Order');
  const required = ORDER_ENTRY_FULFILMENT_STATUSES[to];
  if (required && !required.includes(states.fulfilmentStatus)) {
    throw new OrderDomainError(
      'TRANSITION_BLOCKED',
      `Order cannot become ${to} while fulfilment is ${states.fulfilmentStatus}.`
    );
  }
  const requiredReturn = ORDER_ENTRY_RETURN_STATUSES[to];
  if (requiredReturn && !requiredReturn.includes(states.returnStatus)) {
    throw new OrderDomainError(
      'TRANSITION_BLOCKED',
      `Order cannot become ${to} while the return is ${states.returnStatus}.`
    );
  }
}

/** Checks a fulfilment change against its table and the order status it needs. */
export function assertFulfilmentStatusTransition(
  states: OrderStates,
  to: OrderFulfilmentStatus
): void {
  assertAllowedMove(FULFILMENT_STATUS_TRANSITIONS, states.fulfilmentStatus, to, 'Fulfilment');
  if (!FULFILMENT_ENTRY_ORDER_STATUSES[to].includes(states.status)) {
    throw new OrderDomainError(
      'TRANSITION_BLOCKED',
      `Fulfilment cannot become ${to} while the order is ${states.status}.`
    );
  }
}

/** Checks a return change against its table; a request needs a delivered or returned-to-origin parcel. */
export function assertReturnStatusTransition(states: OrderStates, to: OrderReturnStatus): void {
  assertAllowedMove(RETURN_STATUS_TRANSITIONS, states.returnStatus, to, 'Return');
  if (to === 'requested' && !RETURN_REQUEST_FULFILMENT_STATUSES.includes(states.fulfilmentStatus)) {
    throw new OrderDomainError(
      'TRANSITION_BLOCKED',
      `A return cannot be requested while fulfilment is ${states.fulfilmentStatus}.`
    );
  }
}
