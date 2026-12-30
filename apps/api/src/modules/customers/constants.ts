import type { Permission } from '@repo/contracts';

/** The existing customer visibility permission (docs/unified-inbox/08: "customer panel"); no customers.read exists. */
export const CUSTOMER_DIRECTORY_READ_PERMISSION = 'inbox.read' as const satisfies Permission;

/** Order totals and recent orders also need the existing order read permission. */
export const CUSTOMER_DIRECTORY_ORDERS_PERMISSION = 'orders.read' as const satisfies Permission;

export const CUSTOMER_DIRECTORY_MAX_BODY_BYTES = 2048;

/** Every directory read is repeatable-read and read-only, so one request sees one snapshot. */
export const CUSTOMER_DIRECTORY_READ_TRANSACTION = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;

export const CUSTOMER_DIRECTORY_MESSAGE = {
  invalid: 'Enter a valid customer name or phone fragment to search.',
  forbidden: 'You cannot do that in this workspace.',
  notFound: 'Customer not found.',
} as const;
