import {
  PAYMENT_METHODS,
  type FulfilmentMethod,
  type OrderFulfilmentStatus,
  type OrderPaymentStatus,
  type OrderReturnStatus,
  type OrderStatus,
  type Permission,
} from '@repo/contracts';

import type { LedgerEntryKind, OrderActionId } from './types';

/** A manual payment method as the contract defines it. */
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Labels of the order status values, as the seller reads them. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: 'New',
  confirmed: 'Confirmed',
  processing: 'Processing',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

/** Labels of the payment status values, derived from the ledger. */
export const PAYMENT_STATUS_LABELS: Record<OrderPaymentStatus, string> = {
  unpaid: 'Unpaid',
  partially_paid: 'Partially paid',
  paid: 'Paid',
  refunded: 'Refunded',
};

/** Labels of the fulfilment status values. */
export const FULFILMENT_STATUS_LABELS: Record<OrderFulfilmentStatus, string> = {
  unfulfilled: 'Not packed',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  rto: 'Returned to origin',
};

/** Labels of the fulfilment methods, as the seller reads how the order reaches the customer. */
export const FULFILMENT_METHOD_LABELS: Record<FulfilmentMethod, string> = {
  courier: 'Courier',
  local_delivery: 'Local delivery',
  pickup: 'Customer pickup',
  counter: 'Counter sale',
};

/**
 * Fulfilment labels for pickup and counter orders, which are handed over in person and never packed into a
 * parcel. Only the states that read wrongly for a handover are replaced; `shipped` and `rto` keep the
 * recorded label so no status is invented. Not handed over is the default, and only `delivered` says it was.
 */
export const IN_PERSON_FULFILMENT_STATUS_LABELS: Partial<Record<OrderFulfilmentStatus, string>> = {
  unfulfilled: 'Not ready for handover',
  packed: 'Ready for handover',
  delivered: 'Handed over',
};

/** Shown when a stored state or method is not one this app knows (a newer server, a legacy value); nothing is guessed. */
export const UNRECORDED_STATE_LABEL = 'Not recorded';

/** Labels of the return status values. */
export const RETURN_STATUS_LABELS: Record<OrderReturnStatus, string> = {
  none: 'No return',
  requested: 'Return requested',
  approved: 'Return approved',
  rejected: 'Return rejected',
  received: 'Return received',
  closed: 'Return closed',
};

/** Labels of the manual payment methods. */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  cash: 'Cash',
  cod: 'Cash on delivery',
  bank_transfer: 'Bank transfer',
  other: 'Other',
};

/** The order steps grouped as the screen shows them: order, fulfilment and return. */
export const ORDER_ACTION_GROUPS: readonly (readonly OrderActionId[])[] = [
  ['confirm', 'process', 'cancel'],
  ['pack', 'unpack', 'ship', 'deliver', 'returnToOrigin'],
  ['requestReturn', 'approveReturn', 'rejectReturn', 'receiveReturn', 'closeReturn'],
];

/** Headings of the order step groups, in the same order as ORDER_ACTION_GROUPS. */
export const ORDER_ACTION_GROUP_HEADINGS = ['Order', 'Fulfilment', 'Return'] as const;

/** The button label of each order step. */
export const ORDER_ACTION_LABELS: Record<OrderActionId, string> = {
  confirm: 'Confirm order',
  process: 'Start processing',
  cancel: 'Cancel order',
  pack: 'Mark packed',
  unpack: 'Unpack',
  ship: 'Mark shipped',
  deliver: 'Mark delivered',
  returnToOrigin: 'Mark returned to origin',
  requestReturn: 'Request return',
  approveReturn: 'Approve return',
  rejectReturn: 'Reject return',
  receiveReturn: 'Mark return received',
  closeReturn: 'Close return',
};

/** The permission each order step needs on the client. The server re-checks it; this only shapes the screen. */
export const ORDER_ACTION_PERMISSIONS: Record<OrderActionId, Permission> = {
  confirm: 'orders.create',
  process: 'orders.create',
  cancel: 'orders.create',
  pack: 'orders.create',
  unpack: 'orders.create',
  ship: 'orders.create',
  deliver: 'orders.create',
  returnToOrigin: 'orders.create',
  requestReturn: 'orders.create',
  approveReturn: 'orders.create',
  rejectReturn: 'orders.create',
  receiveReturn: 'orders.create',
  closeReturn: 'orders.create',
};

/** Restocking inspected goods moves stock, so it needs the permission that places and ships orders. */
export const RESTOCK_PERMISSION: Permission = 'orders.create';

/** The permission each ledger entry kind needs on the client. */
export const LEDGER_ENTRY_PERMISSIONS: Record<LedgerEntryKind, Permission> = {
  payment: 'orders.recordPayment',
  refund: 'orders.recordRefund',
};

/** Short month names for the order date, in calendar order. */
// Fill and text colour per state badge tone, using the same semantic tokens as the UI package's count pill.
export const STATE_BADGE_TONE_CLASSES = {
  primary: 'bg-primary',
  neutral: 'bg-muted',
} as const;

export const STATE_BADGE_TEXT_CLASSES = {
  primary: 'text-primary-foreground',
  neutral: 'text-foreground',
} as const;

export const ORDER_MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** Money shown as rupees; the server stores paise and this only formats and parses them. */
export const CURRENCY_SYMBOL = '₹';
export const MINOR_UNITS_PER_MAJOR = 100;
export const MINOR_UNIT_DIGITS = 2;

/** The longest reference a payment or refund may carry, matching the contract. */
export const PAYMENT_REFERENCE_MAX_LENGTH = 128;

/** Field names the server uses for ledger refusals, so the form can show each one beside its input. */
export const LEDGER_FIELD_NAMES = {
  amount: 'amountMinor',
  reference: 'reference',
  method: 'method',
} as const;

/** Field name the server uses for a refused step (a state problem) and for restock lines. */

/** Every visible string of the order detail feature, in one place for copy review. */
export const ORDER_DETAIL_STRINGS = {
  backLabel: 'Back to orders',
  loading: 'Loading order',
  notFoundTitle: 'Order not found',
  notFoundBody: 'This order does not exist in this workspace, or it was removed.',
  loadErrorTitle: 'We could not load this order',
  retryLabel: 'Try again',
  forbiddenTitle: 'You cannot view orders',
  forbiddenBody: 'Ask an owner or admin to give you access to orders.',
  versionConflictBody: 'Someone else updated this order. Reload it and try again.',
  reloadLabel: 'Reload order',
  unauthorizedBody: 'Your session has ended. Sign in again to continue.',
  networkBody: 'We could not reach SellerSet. Check your connection and try again.',
  unknownBody: 'Something went wrong. Try again.',
  noActions: 'No further steps are available for this order.',
  terminalNote: 'This order is closed. Money already received can still be refunded.',
  customerHeading: 'Customer',
  shippingHeading: 'Shipping address',
  itemsHeading: 'Items',
  totalsHeading: 'Order total',
  paymentHeading: 'Payment',
  returnHeading: 'Return',
  statusSummaryHeading: 'Status summary',
  statusSummaryNote: 'Current state only. Order history events are not available yet.',
  trackingNote: 'Tracking and carrier details are not available yet.',
  pendingHandoverNote: 'Handover is in person, so there is no tracking or carrier.',
  handedOverInPersonNote: 'Handed over in person. There is no tracking or carrier.',
  returnStatusNote: 'Restocking is a separate step after the goods are inspected.',
  paymentNote: 'Payments and refunds are recorded by hand. No payment gateway is connected.',
  noConversation: 'Not linked to a conversation.',
  customerRecord: 'Customer record',
  recipientLabel: 'Recipient',
  phoneLabel: 'Phone',
  paidLabel: 'Paid',
  refundedLabel: 'Refunded',
  netPaidLabel: 'Net paid',
  remainingLabel: 'Remaining',
  subtotalLabel: 'Subtotal',
  discountLabel: 'Discount',
  taxLabel: 'Tax',
  shippingLabel: 'Shipping',
  totalLabel: 'Total',
  gateNotice: 'Changing orders is not available yet.',
  unconfirmedChangeNote:
    'If the connection dropped, the change may already be saved. Reload the order to see its current state before you try again.',
  restockConflict:
    'A line was already restocked with a different quantity. Reload the order to see what was recorded.',
  ledgerRoleNote: 'Your role cannot record this.',
  stepRoleNote: 'Your role cannot take this step.',
  actionsHeading: 'Order steps',
  noRestockNote: 'Nothing to restock until the return is received.',
  closedOrderPayment: 'This order is closed, so no new payment can be recorded.',
} as const;

/** Confirmation after each order step the server accepted. */
export const ORDER_STEP_SUCCESS_MESSAGES: Record<OrderActionId, string> = {
  confirm: 'Order confirmed. Stock is reserved for it.',
  process: 'Order is now processing.',
  cancel: 'Order cancelled. Its stock is released.',
  pack: 'Order marked packed.',
  unpack: 'Order unpacked.',
  ship: 'Order marked shipped.',
  deliver: 'Order marked delivered.',
  returnToOrigin: 'Order marked returned to origin.',
  requestReturn: 'Return requested.',
  approveReturn: 'Return approved.',
  rejectReturn: 'Return rejected.',
  receiveReturn: 'Return marked received. Restock inspected goods when ready.',
  closeReturn: 'Return closed.',
};

/** Labels and copy for the payment and refund forms. */
export const LEDGER_FORM_STRINGS: Record<
  LedgerEntryKind,
  { title: string; submit: string; empty: string }
> = {
  payment: {
    title: 'Record payment',
    submit: 'Record payment',
    empty: 'Nothing is left to collect on this order.',
  },
  refund: {
    title: 'Record refund',
    submit: 'Record refund',
    empty: 'No money has been received that can be refunded.',
  },
};

/** Copy for the cancel confirmation dialog. */
export const CANCEL_DIALOG_STRINGS = {
  title: 'Cancel this order?',
  body: 'Cancelling releases the stock held for this order. Money already received stays on the ledger and must be refunded separately.',
  confirm: 'Cancel order',
  keep: 'Keep order',
} as const;

/** Copy for the restock form. */
export const RESTOCK_FORM_STRINGS = {
  title: 'Restock inspected goods',
  body: 'Enter how many units of each line passed inspection and should go back on the shelf. Each line can be restocked only once, so check the quantity before you confirm.',
  review: 'Review restock',
  confirmTitle: 'Confirm restock',
  confirmBody:
    'This puts the units below back on the shelf and cannot be undone. A line cannot be restocked again.',
  confirm: 'Confirm restock',
  back: 'Back',
  noLinesToRestock: 'Every line that shipped already has a restock recorded.',
  checking: 'Checking the stock record…',
  proofFailed:
    'The stock record could not be checked, so nothing was restocked. Retry the check above, then review the lines again.',
  changed:
    'The stock record changed, so nothing was restocked. Review the lines and quantities again.',
  preconditionFailed: {
    permission: 'Your role cannot restock, so nothing was sent.',
    stale:
      'The stock record is being refreshed, so nothing was sent. Confirm again once it has loaded.',
    closed: 'A restock is no longer open for this return, so nothing was sent.',
    lineChanged:
      'The stock record changed, so nothing was sent. Review the lines and quantities again.',
    retired: 'This review was closed or replaced, so nothing was sent. Review the lines again.',
    offline:
      'You are offline, so nothing was sent. Reconnect, then review the lines and confirm again.',
  },
  hiddenWhileRefreshing: 'The restock is hidden while the stock record updates.',
} as const;

/** Copy for the return stock record: what shipment deducted and what a restock put back, from the server's own records. */
export const RETURN_POSITION_STRINGS = {
  heading: 'Stock record',
  loading: 'Loading the stock record…',
  refreshing: 'Updating the stock record…',
  hiddenWhileRefreshing: 'Updating the stock record…',
  unavailable: 'The stock record could not be confirmed. Reload the order to try again.',
  shippedLabel: 'Shipped',
  restockedLabel: 'Restocked',
  notRestocked: 'No restock recorded',
  notShipped: 'Nothing shipped',
  restockedOf: (restocked: number, shipped: number) =>
    `${restocked} of ${shipped} back on the shelf`,
  inconsistent:
    'The stock record for this order does not match its lines, so restocking is not offered. It needs review before anything is put back.',
  rtoNote:
    'The parcel came back to origin. Its stock stays deducted until a received return is inspected and restocked.',
  closeFirstNote:
    'Closing this return before restocking ends the chance to restock it. Units without a restock record are not put back on the shelf.',
  allRestockedNote: 'Every line that shipped has a restock recorded.',
  closedNote:
    'This return is closed. Units without a restock record were not put back on the shelf.',
  rejectedNote: 'This return was rejected. Nothing is restocked.',
  noRefundNote:
    'Restocking and returns never refund money. Refunds are recorded in the payment ledger.',
  notAvailableHere: 'The stock record and restock are not available in this view yet.',
} as const;

/** Payment history is loaded only on demand and paged by the server. */
export const PAYMENT_HISTORY_PAGE_SIZE = 25;
export const PAYMENT_HISTORY_STRINGS = {
  show: 'View payment history',
  hide: 'Hide payment history',
  heading: 'Payment history',
  loading: 'Loading payment history…',
  empty: 'No payments or refunds recorded.',
  payment: 'Payment',
  refund: 'Refund',
  member: 'Member',
  loadingMore: 'Loading…',
  loadMore: 'Load more entries',
} as const;
