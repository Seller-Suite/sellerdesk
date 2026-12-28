export const ORDERS_ROUTE_SEGMENT = 'orders';

export const ORDER_MESSAGES = {
  CREATE_DISABLED: 'Creating orders is not available yet.',
  VALIDATION_FAILED: 'Check the order details.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
  CUSTOMER_NOT_FOUND: 'Customer not found.',
  CONVERSATION_NOT_FOUND: 'Conversation not found for this customer.',
  VARIANT_NOT_FOUND: 'This product variant is not available.',
} as const;
