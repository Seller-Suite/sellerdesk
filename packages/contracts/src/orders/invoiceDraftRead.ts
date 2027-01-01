import { z } from 'zod';
import { orderDetailSchema } from './orderRead';
import { orderItemSnapshotSchema } from './orders';

/** Only the immutable order-line amounts and display fields needed for an internal draft. */
export const invoiceDraftLineSchema = orderItemSnapshotSchema.pick({
  lineId: true,
  productName: true,
  variantLabel: true,
  quantity: true,
  unitPriceMinor: true,
  taxBasisPoints: true,
  discountMinor: true,
  grossMinor: true,
  netMinor: true,
  taxMinor: true,
  totalMinor: true,
});

/** An unissued draft projection, not an invoice document, with no customer or delivery data. */
export const invoiceDraftOrderSchema = orderDetailSchema
  .pick({
    id: true,
    version: true,
    orderNumber: true,
    currency: true,
    status: true,
    paymentStatus: true,
    totals: true,
    payment: true,
  })
  .extend({ items: z.array(invoiceDraftLineSchema) });

export type InvoiceDraftOrder = z.infer<typeof invoiceDraftOrderSchema>;

export const actorBoundInvoiceDraftPathSchema = z.strictObject({
  workspaceId: z.uuid(),
  orderId: z.uuid(),
});
export const actorBoundInvoiceDraftRequestSchema = z.strictObject({ expectedMemberId: z.uuid() });
export const actorBoundInvoiceDraftResponseSchema = z.strictObject({
  memberId: z.uuid(),
  workspaceId: z.uuid(),
  order: invoiceDraftOrderSchema,
});

export type ActorBoundInvoiceDraftResponse = z.infer<typeof actorBoundInvoiceDraftResponseSchema>;
