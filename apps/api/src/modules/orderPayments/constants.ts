import type { Permission, RecordLedgerEntryInput } from '@repo/contracts';

/** Dedicated permission the trusted caller must already hold for each kind of entry; the role matrix lives in @repo/contracts. */
export const LEDGER_ENTRY_PERMISSIONS: Readonly<
  Record<RecordLedgerEntryInput['kind'], Permission>
> = {
  payment: 'orders.recordPayment',
  refund: 'orders.recordRefund',
};

/** Order statuses that end an order: no new payment is accepted, but money already received can be refunded. */
export const PAYMENT_CLOSED_ORDER_STATUSES: readonly string[] = ['cancelled', 'returned'];

/** Prefix of the advisory lock that serialises retries of one idempotency key in one workspace. */
export const LEDGER_KEY_LOCK_PREFIX = 'order-payment-entry';

/** Names of the database constraints raised by the ledger triggers (migration 0016). */
export const LEDGER_DB_CONSTRAINTS = {
  OVERPAYMENT: 'order_payment_entries_overpayment',
  REFUND_EXCEEDS_PAID: 'order_payment_entries_refund_exceeds_paid',
} as const;

/** Shape of a workspace, member or order id; anything else cannot match a row. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POSTGRES_CHECK_VIOLATION = '23514';

export const LEDGER_MESSAGES = {
  VALIDATION_FAILED: 'Check the payment details.',
  INVALID_HISTORY_CURSOR: 'This page token is not valid. Start again from the first page.',
  IDEMPOTENCY_KEY_INVALID: 'Send an idempotency key of printable characters, up to 128.',
  ORDER_TERMINAL:
    'A cancelled or returned order cannot receive a payment; record a refund instead.',
  ORDER_NOT_FOUND: 'Order not found.',
  RECORDING_DISABLED: 'Recording payments and refunds is not available yet.',
  FORBIDDEN: 'You cannot do that in this workspace.',
  IDEMPOTENCY_KEY_REQUIRED: 'Send an Idempotency-Key header of printable characters, up to 128.',
  IDEMPOTENCY_CONFLICT: 'This request does not match the original.',
} as const;

export const LEDGER_ROUTE_SEGMENTS = {
  ORDERS: 'orders',
  PAYMENTS: 'payments',
  REFUNDS: 'refunds',
} as const;
