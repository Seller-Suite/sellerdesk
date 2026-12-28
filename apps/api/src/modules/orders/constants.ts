export const ORDERS_ROUTE_SEGMENT = 'orders';

export const ORDER_MESSAGES = {
  CREATE_DISABLED: 'Creating orders is not available yet.',
  VALIDATION_FAILED: 'Check the order details.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
  CUSTOMER_NOT_FOUND: 'Customer not found.',
  CONVERSATION_NOT_FOUND: 'Conversation not found for this customer.',
  VARIANT_NOT_FOUND: 'This product variant is not available.',
  ORDER_NOT_FOUND: 'Order not found.',
  INVALID_CURSOR: 'This page token is not valid. Start again from the first page.',
  INVALID_QUERY: 'Check the filters.',
} as const;

/** Version tag inside the opaque order cursor, so the format can change without breaking old tokens silently. */
export const ORDER_CURSOR_VERSION = 1;

/** Read queries run on one snapshot so a page, its line counts and its payment sums agree. */
export const ORDER_READ_TRANSACTION = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;
