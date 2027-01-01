import type { Permission } from '@repo/contracts';

/**
 * Hard-false until a durable, authoritative receipt and operation reconciliation exist. The in-memory
 * coordinator only protects one runtime: after a browser restart, in a new tab or on another device an
 * earlier request with an unknown outcome is forgotten and a second submit could create a duplicate.
 * While false, the Orders route shows no Create order entry, reads no capability and opens no editor,
 * whatever the server gate reports. Change it only with the recovery work in
 * docs/order-management/manualOrderCreateRecoveryBlocker.md.
 *
 * Even when on, the entry opens only where an authoritative physical connection signal exists. That is the
 * browser today (`createOrderConnectionProof`); native is false until a verified native signal is added.
 * The same proof is handed to `useWorkspaceWriteCapabilities` (#164), so capability reads stop at the connection
 * event, and the coordinator re-proves it synchronously immediately before dispatch.
 */
export const MANUAL_ORDER_CREATE_MOUNT_ENABLED: boolean = false;

export const CREATE_ORDER_LABELS = {
  open: 'Create order',
  title: 'Create order',
  back: 'Back to orders',
  checking: 'Checking order access…',
  unavailable: 'Order creation is no longer available for this workspace.',
  webOnly: 'Creating an order is available on the web app for now.',
  offline: 'You are offline. Reconnect to create an order.',
} as const;

// Everything the manual order host needs before it will read capabilities or show an editor.
export const CREATE_ORDER_PERMISSIONS: readonly Permission[] = [
  'orders.create',
  'orders.read',
  'inbox.read',
  'products.read',
];
