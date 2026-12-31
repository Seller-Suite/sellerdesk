import type { Permission } from '@repo/contracts';

/**
 * Hard-false until a durable, authoritative receipt and operation reconciliation exist. The in-memory
 * coordinator only protects one runtime: after a browser restart, in a new tab or on another device an
 * earlier request with an unknown outcome is forgotten and a second submit could create a duplicate.
 * While false, the Orders route shows no Create order entry, reads no capability and opens no editor,
 * whatever the server gate reports. Change it only with the recovery work in
 * docs/order-management/manualOrderCreateRecoveryBlocker.md.
 */
export const MANUAL_ORDER_CREATE_MOUNT_ENABLED: boolean = false;

export const CREATE_ORDER_LABELS = {
  open: 'Create order',
  back: 'Back to orders',
  checking: 'Checking order access…',
  unavailable: 'Order creation is no longer available for this workspace.',
} as const;

// Everything the manual order host needs before it will read capabilities or show an editor.
export const CREATE_ORDER_PERMISSIONS: readonly Permission[] = [
  'orders.create',
  'orders.read',
  'inbox.read',
  'products.read',
];
