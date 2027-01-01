import type { CustomerErasureImpactCounts, Permission } from '@repo/contracts';

/** Query key segments: the workspace id at index 2, where the app's workspace cache rules look for it, then the whole visit scope. */
export const ERASURE_IMPACT_QUERY_KEY = ['customer-privacy', 'erasure-impact'] as const;
export const ERASURE_IMPACT_KEY_INDEX = { workspace: 2, scope: 3 } as const;

/** The one permission that may review erasure impact; the server decides again on every read. */
export const ERASURE_REVIEW_PERMISSION = 'customers.erase' satisfies Permission;

/** Each count the preview returns, in display order, with a plain label. */
export const ERASURE_IMPACT_ROWS: readonly {
  key: keyof CustomerErasureImpactCounts;
  label: string;
}[] = [
  { key: 'orders', label: 'Orders' },
  { key: 'shippingSnapshots', label: 'Shipping address snapshots' },
  { key: 'orderNotes', label: 'Orders with a customer note' },
  { key: 'internalNotes', label: 'Orders with an internal note' },
  { key: 'orderLineSnapshots', label: 'Order line snapshots' },
  { key: 'paymentEntries', label: 'Payment ledger entries' },
  { key: 'paymentReferences', label: 'Payment entries with a reference' },
];

export const ERASURE_IMPACT_STRINGS = {
  heading: 'Erasure impact review',
  loading: 'Checking what this customer’s order history holds…',
  offline: 'You are offline. Reconnect to check erasure impact again.',
  refresh: 'Refresh',
  retry: 'Try again',
  noPermission: 'You do not have permission to review customer erasure impact.',
  notSupported: 'Erasure cannot be run from SellerSet yet. This review changes nothing.',
  blocked: (orders: number) =>
    `${orders} ${orders === 1 ? 'order is' : 'orders are'} linked to this customer. Order history blocks erasure.`,
  notBlocked: 'No orders are linked to this customer. Zero counts do not permit erasure.',
  retention:
    'The legal retention period for financial records has not been confirmed. This review does not decide what may be kept or removed.',
  countsOnly:
    'Counts only. Names, contact details, addresses, notes, amounts and payment references are not shown, and the contents of free-text fields are not classified.',
  forbidden: 'You do not have permission to review erasure impact in this workspace.',
  notFound: 'This customer is not available in this workspace.',
  unauthorized: 'Your session has ended. Sign in again to continue.',
  network: 'We could not reach SellerSet. Check your connection and try again.',
  unknown: 'We could not load the erasure impact review. Try again.',
} as const;
