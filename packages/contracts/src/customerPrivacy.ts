import { z } from 'zod';

/** The only data this read may return: counts. No identifiers, text, addresses, amounts or references. */
export const customerErasureImpactCountsSchema = z.strictObject({
  orders: z.int().nonnegative(),
  shippingSnapshots: z.int().nonnegative(),
  orderNotes: z.int().nonnegative(),
  internalNotes: z.int().nonnegative(),
  orderLineSnapshots: z.int().nonnegative(),
  paymentEntries: z.int().nonnegative(),
  paymentReferences: z.int().nonnegative(),
});

/**
 * The read-only customer erasure impact preview. It authorizes nothing: `execution` stays
 * `not_supported` and `financialRetentionPolicy` stays `unresolved` until a governed, audited
 * pathway and a confirmed legal retention period exist (docs/order-management/02).
 */
export const customerErasureImpactResponseSchema = z
  .strictObject({
    counts: customerErasureImpactCountsSchema,
    orderHistoryBlocksErasure: z.boolean(),
    execution: z.literal('not_supported'),
    financialRetentionPolicy: z.literal('unresolved'),
  })
  .refine(
    ({ counts, orderHistoryBlocksErasure }) => orderHistoryBlocksErasure === counts.orders > 0,
    'Order history blocks erasure exactly when orders exist.'
  )
  .refine(
    ({ counts }) =>
      counts.shippingSnapshots <= counts.orders &&
      counts.orderNotes <= counts.orders &&
      counts.internalNotes <= counts.orders &&
      counts.paymentReferences <= counts.paymentEntries &&
      (counts.orders > 0 || (counts.orderLineSnapshots === 0 && counts.paymentEntries === 0)),
    'Counts must be consistent with the number of orders.'
  );

export type CustomerErasureImpactCounts = z.infer<typeof customerErasureImpactCountsSchema>;
export type CustomerErasureImpactResponse = z.infer<typeof customerErasureImpactResponseSchema>;
