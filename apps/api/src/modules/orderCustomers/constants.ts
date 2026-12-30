import type { Permission } from '@repo/contracts';

/** Order creation and the existing customer visibility boundary must both hold. */
export const CUSTOMER_PICKER_PERMISSIONS = [
  'orders.read',
  'orders.create',
  'inbox.read',
] as const satisfies readonly Permission[];

export const CUSTOMER_PICKER_ROUTE = 'order-customers';
export const CUSTOMER_PICKER_MAX_BODY_BYTES = 4096;
export const CUSTOMER_PICKER_MESSAGE = {
  disabled: 'Order creation is not available yet.',
  invalid: 'Enter a valid customer name or phone fragment to search.',
  forbidden: 'You cannot do that in this workspace.',
} as const;
