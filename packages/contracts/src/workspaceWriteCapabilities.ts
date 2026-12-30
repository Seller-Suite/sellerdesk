import { z } from 'zod';

import { CURRENCIES } from './currencies';
import { orderCurrencySchema } from './orders/money';
import { PERMISSIONS } from './permissions';

/**
 * Effective, read-only availability for these three mutation endpoints at the time of the read.
 * This is not authorization for a later write; the server rechecks its gate, membership and request.
 */
export const workspaceWriteCapabilitiesSchema = z
  .strictObject({
    workspaceId: z.uuid(),
    memberId: z.uuid(),
    // Only a canonical persisted currency; null means no valid authoritative value.
    currency: z.enum(CURRENCIES.map(({ code }) => code)).nullable(),
    permissions: z.array(z.enum(PERMISSIONS)),
    canCreateOrder: z.boolean(),
    canCreateProduct: z.boolean(),
    canAdjustStock: z.boolean(),
  })
  .refine(
    (value) =>
      (!value.canCreateOrder || value.permissions.includes('orders.create')) &&
      ((!value.canCreateProduct && !value.canAdjustStock) ||
        value.permissions.includes('products.write')),
    'An enabled capability requires its mutation permission.'
  )
  .refine(
    (value) =>
      (!value.canAdjustStock || value.currency !== null) &&
      ((!value.canCreateOrder && !value.canCreateProduct) ||
        orderCurrencySchema.safeParse(value.currency).success),
    'An enabled capability requires its supported workspace currency.'
  );

export type WorkspaceWriteCapabilities = z.output<typeof workspaceWriteCapabilitiesSchema>;
