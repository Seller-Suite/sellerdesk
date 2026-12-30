import { MAX_MINOR_UNITS, STOCK_REASON_MAX_LENGTH, type Permission } from '@repo/contracts';

/** The permission the API requires to adjust stock (`products.write` on verified membership). */
export const STOCK_ADJUSTMENT_PERMISSION: Permission = 'products.write';
/** A stock preview also requires permission to read the underlying stock. */
export const STOCK_READ_PERMISSION: Permission = 'products.read';

/** A whole number with an optional sign; the Unicode minus is normalised to a hyphen before matching. */
export const SIGNED_WHOLE_NUMBER_PATTERN = /^[+-]?\d+$/;

export const UNICODE_MINUS = '−';

/** Field messages. The server's own wording is reused where the API already has a message for the rule. */
export const STOCK_ADJUSTMENT_MESSAGES = {
  QUANTITY_REQUIRED: 'Enter how much stock to add or remove.',
  QUANTITY_WHOLE_NUMBER: 'Enter a whole number, such as 5 to add or -3 to remove.',
  QUANTITY_NONZERO: 'Enter a whole number other than zero.',
  QUANTITY_OUT_OF_RANGE: `Enter a quantity between -${MAX_MINOR_UNITS} and ${MAX_MINOR_UNITS}.`,
  STOCK_BELOW_RESERVED: 'Stock on hand cannot drop below what is reserved for orders.',
  STOCK_OVERFLOW: 'Stock on hand would exceed the maximum.',
  REASON_REQUIRED: 'Enter a reason for this adjustment.',
  REASON_TOO_LONG: `Keep the reason to ${STOCK_REASON_MAX_LENGTH} characters or fewer.`,
  REASON_SINGLE_LINE: 'Write the reason on one line, without control characters.',
  REASON_NO_CONTACT_DETAILS: 'Leave contact details out of the reason.',
  REASON_INVALID: 'Check the adjustment reason.',
} as const;

export const STOCK_ADJUSTMENT_COPY = {
  DRAFT_NOTICE: 'Draft only. Nothing is saved and your stock does not change.',
  SUBMIT_NOTICE:
    'Confirming records a permanent stock movement on the server. Check the quantity and reason first.',
  NO_PERMISSION: 'You do not have permission to adjust stock.',
  STOCK_UNAVAILABLE:
    'Current stock for this product is not available, so the change cannot be previewed.',
  QUANTITY_LABEL: 'Quantity change',
  QUANTITY_PLACEHOLDER: 'e.g. 5 or -3',
  QUANTITY_HINT: 'Use a positive number to add stock and a negative number to remove it.',
  REASON_LABEL: 'Reason',
  REASON_PLACEHOLDER: 'e.g. Stock count correction',
  REASON_HINT: `Required. One line, up to ${STOCK_REASON_MAX_LENGTH} characters, with no phone numbers or email addresses.`,
  PREVIEW_TITLE: 'Stock preview',
  BEFORE_LABEL: 'Before',
  AFTER_LABEL: 'After',
  NOT_AVAILABLE: '-',
} as const;

/** The three stock figures shown before and after a change, in display order. */
export const STOCK_PREVIEW_ROWS = [
  { key: 'onHand', label: 'On hand' },
  { key: 'reserved', label: 'Reserved' },
  { key: 'available', label: 'Available' },
] as const;
