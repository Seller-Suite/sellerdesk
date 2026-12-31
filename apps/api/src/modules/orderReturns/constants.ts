/** Shape of a workspace, member or order id; anything else cannot match a row. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The path segment under an order that serves the return and restock position. */
export const RETURN_POSITION_SEGMENT = 'return-position';

/** The only error text of the ledger fault; the stock record itself is never returned to the caller. */
export const RETURN_LEDGER_FAULT = 'order_ledger_inconsistent';

export const RETURN_POSITION_MESSAGES = {
  ORDER_NOT_FOUND: 'Order not found.',
  FORBIDDEN: 'You cannot do that in this workspace.',
} as const;
