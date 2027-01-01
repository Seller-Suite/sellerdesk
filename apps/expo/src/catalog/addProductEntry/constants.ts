/**
 * The app-session coordinator cannot reconcile an unknown create after a reload, another tab or device.
 * A new idempotency key could create another SKU-less product after a lost response. Keep this
 * independent from the server's default-off CATALOG_WRITES_ENABLED until authoritative recovery and
 * catalog write governance are verified (docs/order-management/03-catalog-write.md).
 * While false, the route stays read-only and mounts no create capability reader or product form.
 */
export const ADD_PRODUCT_MOUNT_ENABLED: boolean = false;

export const ADD_PRODUCT_LABELS = {
  open: 'Add product',
  back: 'Back to products',
} as const;
