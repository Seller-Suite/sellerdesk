import type { Permission } from '@repo/contracts';

export const ORDERS_ROUTE_SEGMENT = 'orders';

export const ORDER_MESSAGES = {
  WRITES_DISABLED: 'Creating, confirming and cancelling orders is not available yet.',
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

/** Confirming reserves stock for an order, so it needs the same permission as placing one (no separate confirm permission exists). */
export const ORDER_CONFIRM_PERMISSION: Permission = 'orders.create';

/** Cancelling releases the stock an order holds, so it needs the same permission as placing one (no separate cancel permission exists). */
export const ORDER_CANCEL_PERMISSION: Permission = 'orders.create';
