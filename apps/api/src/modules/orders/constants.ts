import type { Permission } from '@repo/contracts';

export const ORDERS_ROUTE_SEGMENT = 'orders';

export const ORDER_MESSAGES = {
  WRITES_DISABLED: 'Changing orders is not available yet.',
  MANUAL_CREATE_DISABLED: 'Creating orders is not available yet.',
  CLIENT_UPGRADE_REQUIRED:
    'This order uses a fulfilment method this version of the app cannot show or change. Update the app to continue.',
  VALIDATION_FAILED: 'Check the order details.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
  CUSTOMER_NOT_FOUND: 'Customer not found.',
  CONVERSATION_NOT_FOUND: 'Conversation not found for this customer.',
  VARIANT_NOT_FOUND: 'This product variant is not available.',
  ORDER_NOT_FOUND: 'Order not found.',
  INVALID_CURSOR: 'This page token is not valid. Start again from the first page.',
  INVALID_QUERY: 'Check the filters.',
  ORDER_NOT_CONFIRMABLE: 'This order can no longer be confirmed.',
  INSUFFICIENT_STOCK: 'Not enough stock is available.',
  VARIANT_UNAVAILABLE: 'This product variant is no longer available.',
  ORDER_NOT_CANCELLABLE: 'This order can no longer be cancelled.',
  ORDER_NOT_PROCESSABLE: 'This order is not ready to be processed.',
  ORDER_NOT_PACKABLE: 'This order is not ready to be packed.',
  ORDER_NOT_SHIPPABLE: 'This order is not ready to be shipped.',
  ORDER_NOT_DELIVERABLE: 'This order is not ready to be marked delivered.',
  VERSION_CONFLICT: 'This order changed since you loaded it. Reload it and try again.',
  ORDER_NOT_UNPACKABLE: 'This order is not packed, so it cannot be unpacked.',
  ORDER_NOT_RETURNABLE_TO_ORIGIN: 'This order is not shipped, so it cannot be returned to origin.',
  RETURN_NOT_REQUESTABLE:
    'A return can be requested only for a delivered or returned-to-origin order with no earlier return.',
  RETURN_NOT_DECIDABLE: 'This return has not been requested, or has already been decided.',
  RETURN_NOT_RECEIVABLE: 'This return is not approved, so it cannot be marked received.',
  RETURN_NOT_CLOSABLE: 'This return has not been received, so it cannot be closed.',
  RETURN_NOT_RESTOCKABLE: 'Only a received return can have goods restocked.',
  RESTOCK_LINES_INVALID: 'Name only lines of this order, with no more than was deducted.',
} as const;

/** Version tag inside the opaque order cursor, so the format can change without breaking old tokens silently. */
export const ORDER_CURSOR_VERSION = 1;

/** Read queries run on one snapshot so a page, its line counts and its payment sums agree. */
export const ORDER_READ_TRANSACTION = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;

/** The field name a refused confirmation reports an order-state problem under. */
export const ORDER_STATUS_FIELD = 'status';

/** The field name a refused return step reports a return-state problem under. */
export const ORDER_RETURN_STATUS_FIELD = 'returnStatus';

/** Confirming reserves stock for an order, so it needs the same permission as placing one (no separate confirm permission exists). */
export const ORDER_CONFIRM_PERMISSION: Permission = 'orders.create';

/** Cancelling releases the stock an order holds, so it needs the same permission as placing one (no separate cancel permission exists). */
export const ORDER_CANCEL_PERMISSION: Permission = 'orders.create';

/** Shipping deducts the stock an order holds, so it needs the same permission as placing one (no separate fulfilment permission exists). */
export const ORDER_SHIP_PERMISSION: Permission = 'orders.create';

/** Marking an order delivered is a fulfilment step of the same kind, so it needs the same permission as placing one. */
export const ORDER_DELIVER_PERMISSION: Permission = 'orders.create';

/** Moving a confirmed order into processing is a fulfilment step of the same kind, so it needs the same permission as placing one. */
export const ORDER_PROCESS_PERMISSION: Permission = 'orders.create';

/** Packing is a fulfilment step of the same kind, so it needs the same permission as placing one. */
export const ORDER_PACK_PERMISSION: Permission = 'orders.create';

/** Unpacking is a fulfilment step of the same kind, so it needs the same permission as placing one. */
export const ORDER_UNPACK_PERMISSION: Permission = 'orders.create';

/** Marking a shipped parcel returned to origin is a fulfilment step of the same kind, so it needs the same permission as placing one. */
export const ORDER_RETURN_TO_ORIGIN_PERMISSION: Permission = 'orders.create';

/** Recording a customer's return request is an order change of the same kind as placing one, so it needs the same permission. */
export const ORDER_RETURN_REQUEST_PERMISSION: Permission = 'orders.create';

/** Approving a return request changes no stock or payment, so it needs the same permission as placing an order. */
export const ORDER_RETURN_APPROVE_PERMISSION: Permission = 'orders.create';

/** Rejecting a return request changes no stock or payment, so it needs the same permission as placing an order. */
export const ORDER_RETURN_REJECT_PERMISSION: Permission = 'orders.create';

/** Marking an approved return received moves no stock or money, so it needs the same permission as placing an order. */
export const ORDER_RETURN_RECEIVE_PERMISSION: Permission = 'orders.create';

/** Closing a received return moves no stock or money, so it needs the same permission as placing an order. */
export const ORDER_RETURN_CLOSE_PERMISSION: Permission = 'orders.create';

/** Restocking inspected goods moves stock for an order, so it needs the same permission as shipping one (no separate stock permission exists for orders). */
export const ORDER_RETURN_RESTOCK_PERMISSION: Permission = 'orders.create';

/** The field name a refused restock reports a line problem under. */
export const ORDER_RESTOCK_LINES_FIELD = 'lines';
