import type { Permission } from '@repo/contracts';

// The permission a member needs before the order detail reads anything.
export const ORDERS_READ_PERMISSION = 'orders.read' as const satisfies Permission;

// What the order detail host says while it waits for a coherent session and workspace, and when the member may not read orders.
export const ORDER_DETAIL_HOST_STRINGS = {
  waiting: 'Loading order…',
  denied: 'You do not have access to orders in this workspace.',
} as const;

/**
 * Hard-false for every path that hosts the order detail, the deep link and the landing embed alike. It stays false
 * until central integration verifies the return and restock position read, the restock dispatch and a durable
 * receipt; while false the detail shows the plain "not available in this view yet" return card and reads no
 * return position and sends no restock.
 */
export const RETURN_STOCK_ENABLED: boolean = false;

// Cached order reads that hold private detail and payment history, removed when a visit retires them.
export const ORDER_PRIVATE_CACHE_KINDS = ['detail', 'payment-history'] as const;

/** Paired with the mounted actor-bound draft read. Independent of every order or invoice write gate. */
export const INVOICE_DRAFT_PREVIEW_MOUNT_ENABLED: boolean = true;
