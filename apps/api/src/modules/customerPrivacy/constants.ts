import type { Permission } from '@repo/contracts';

/** The privacy permission that already gates the preview service; the role matrix grants it to owners and admins only. */
export const ERASURE_IMPACT_PERMISSION = 'customers.erase' satisfies Permission;

/** Path segment under a workspace, kept apart from the customer directory's own routes. */
export const CUSTOMER_PRIVACY_ROUTE = 'customer-privacy';
export const ERASURE_IMPACT_SEGMENT = 'erasure-impact';

export const CUSTOMER_PRIVACY_MESSAGES = {
  forbidden: 'You cannot do that in this workspace.',
  customerNotFound: 'Customer not found.',
  invalidRequest: 'The request is not valid.',
} as const;
