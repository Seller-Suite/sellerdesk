/** Order lifecycle. Payment, fulfilment and return are separate states; none of them is derived from another. */
export const ORDER_STATUSES = [
  'new',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
  'returned',
] as const;

/** Order statuses that can never change again; a public payment summary shows nothing left to collect on them. */
export const ORDER_TERMINAL_STATUSES = [
  'cancelled',
  'returned',
] as const satisfies readonly (typeof ORDER_STATUSES)[number][];

/** Derived from the payment ledger only. Sharing an invoice or a link never changes it. */
export const ORDER_PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid', 'refunded'] as const;

/** Physical movement of the parcel. `rto` is return to origin after a failed delivery. */
export const ORDER_FULFILMENT_STATUSES = [
  'unfulfilled',
  'packed',
  'shipped',
  'delivered',
  'rto',
] as const;

/** How an order reaches the customer. `courier` is the original behaviour and the value an omitted method means. */
export const FULFILMENT_METHODS = ['courier', 'local_delivery', 'pickup', 'counter'] as const;

/** The method an order has when a request omits it, so requests made before methods existed keep working. */
export const DEFAULT_FULFILMENT_METHOD =
  'courier' as const satisfies (typeof FULFILMENT_METHODS)[number];

/** Methods whose goods travel to the customer and so need a shipping address; pickup and counter hand over in person. */
export const ADDRESS_REQUIRED_FULFILMENT_METHODS = [
  'courier',
  'local_delivery',
] as const satisfies readonly (typeof FULFILMENT_METHODS)[number][];

/** Field messages for the fulfilment-method and address rule. */
export const FULFILMENT_ADDRESS_MESSAGES = {
  ADDRESS_REQUIRED: 'A shipping address is required for courier and local delivery orders.',
  ADDRESS_NOT_ALLOWED: 'Pickup and counter orders do not take a shipping address.',
} as const;

/** Customer return handling, independent of the order status. */
export const ORDER_RETURN_STATUSES = [
  'none',
  'requested',
  'approved',
  'rejected',
  'received',
  'closed',
] as const;

/** Launch allowlist: orders are billed in INR. An order always uses its workspace's validated currency, so widening this list is the only change needed to support another one. */
export const ORDER_CURRENCIES = ['INR'] as const;

/** Largest amount or stock count, matching a Postgres `integer` column so the next database slice needs no wider type. */
export const MAX_MINOR_UNITS = 2_147_483_647;
export const ORDER_LINE_QUANTITY_MAX = 10_000;
export const ORDER_LINES_MAX = 100;
export const BASIS_POINTS_MAX = 10_000;

export const ORDER_NOTES_MAX_LENGTH = 1000;
export const ORDER_TEXT_MAX_LENGTH = 200;
export const ADDRESS_NAME_MAX_LENGTH = 120;
export const ADDRESS_PART_MAX_LENGTH = 100;
export const POSTAL_CODE_MAX_LENGTH = 12;
export const PAYMENT_REFERENCE_MAX_LENGTH = 128;

/** E.164 phone number and India's six-digit PIN code. */
export const PHONE_E164_PATTERN = /^\+[1-9]\d{6,14}$/;
export const INDIA_PIN_CODE_PATTERN = /^[1-9]\d{5}$/;

/** Each reserve, release, deduct or restock is applied once per order line. */
export const STOCK_MOVEMENT_KINDS = ['reserve', 'release', 'deduct', 'restock'] as const;

/** The stock ledger also records manual count corrections, which carry a signed quantity. */
export const STOCK_LEDGER_KINDS = [...STOCK_MOVEMENT_KINDS, 'adjustment'] as const;

/** Catalog lifecycle: archived products and variants stay on past orders but cannot be sold. */
export const CATALOG_STATUSES = ['active', 'archived'] as const;

export const PAYMENT_LEDGER_KINDS = ['payment', 'refund'] as const;
/** Manual methods only; no gateway exists yet. `cod` is recorded when the seller records the collection. */
export const SKU_MAX_LENGTH = 64;
export const PRODUCT_NAME_MAX_LENGTH = 200;
export const PRODUCT_DESCRIPTION_MAX_LENGTH = 2000;
export const PRODUCT_CATEGORY_MAX_LENGTH = 100;
export const STOCK_REASON_MAX_LENGTH = 200;

export const PAYMENT_METHODS = ['upi', 'cash', 'cod', 'bank_transfer', 'other'] as const;

/** Domain error codes, kept apart from the shared API error list until the API slice maps them. */
export const ORDER_ERROR_CODES = {
  AMOUNT_OUT_OF_RANGE: 'AMOUNT_OUT_OF_RANGE',
  UNSUPPORTED_ORDER_CURRENCY: 'UNSUPPORTED_ORDER_CURRENCY',
  CURRENCY_MISMATCH: 'CURRENCY_MISMATCH',
  DISCOUNT_EXCEEDS_GROSS: 'DISCOUNT_EXCEEDS_GROSS',
  INVALID_LINE_COUNT: 'INVALID_LINE_COUNT',
  INVALID_TRANSITION: 'INVALID_TRANSITION',
  TRANSITION_BLOCKED: 'TRANSITION_BLOCKED',
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
  STOCK_INVARIANT: 'STOCK_INVARIANT',
  STOCK_MOVEMENT_CONFLICT: 'STOCK_MOVEMENT_CONFLICT',
  STOCK_MOVEMENT_NOT_ALLOWED: 'STOCK_MOVEMENT_NOT_ALLOWED',
  RESTOCK_NOT_INSPECTED: 'RESTOCK_NOT_INSPECTED',
  OVERPAYMENT: 'OVERPAYMENT',
  REFUND_EXCEEDS_PAID: 'REFUND_EXCEEDS_PAID',
} as const;

/** Order list paging: the default page, the largest page a caller may ask for, and the longest opaque cursor accepted. */
export const ORDER_LIST_DEFAULT_LIMIT = 25;
export const ORDER_LIST_MAX_LIMIT = 100;
export const ORDER_CURSOR_MAX_LENGTH = 256;

/** The canonical order number: `ORD-` plus the sequence, zero-padded to six digits and widening beyond. */
export const ORDER_NUMBER_PATTERN = /^ORD-\d{6,10}$/;

/** Manual order customer picker limits; search terms and results never travel in a URL. */
export const CUSTOMER_PICKER_QUERY_MIN = 3;
export const CUSTOMER_PICKER_QUERY_MAX = 120;
export const CUSTOMER_PICKER_LIMIT = 20;
