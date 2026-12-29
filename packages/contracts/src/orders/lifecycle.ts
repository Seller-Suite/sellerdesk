import { z } from 'zod';
import { ORDER_PAYMENT_STATUSES, PAYMENT_LEDGER_KINDS, PAYMENT_METHODS } from './constants';
import { minorUnitsSchema, orderQuantitySchema } from './money';
import { orderDetailSchema } from './orderRead';
import { publicOrderSchema } from './orders';

/** The body of GET one order: the order with its payment summary. */
export const orderDetailResponseSchema = z.strictObject({ order: orderDetailSchema });

export type OrderDetailResponse = z.infer<typeof orderDetailResponseSchema>;

/** The body of a successful order step (confirm, cancel, process, pack, unpack, ship, deliver, return steps): the order after the step, without the payment summary. */
export const orderStepResponseSchema = z.strictObject({ order: publicOrderSchema });

export type OrderStepResponse = z.infer<typeof orderStepResponseSchema>;

/** The body of an inspected restock: the order after the restock and the quantity recorded for each requested line. */
export const restockReturnResponseSchema = z.strictObject({
  order: publicOrderSchema,
  restocked: z.array(z.strictObject({ orderItemId: z.uuid(), quantity: orderQuantitySchema })),
});

export type RestockReturnResponse = z.infer<typeof restockReturnResponseSchema>;

/** One payment or refund entry as a caller may see it: no workspace, idempotency key or request hash. */
export const publicLedgerEntrySchema = z.strictObject({
  id: z.uuid(),
  orderId: z.uuid(),
  kind: z.enum(PAYMENT_LEDGER_KINDS),
  amountMinor: minorUnitsSchema.min(1),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().nullable(),
  recordedByMemberId: z.uuid(),
  recordedAt: z.iso.datetime(),
});

export type PublicLedgerEntry = z.infer<typeof publicLedgerEntrySchema>;

/** The order's own money position after an entry: never a customer-level balance. */
export const orderLedgerSummarySchema = z.strictObject({
  paymentStatus: z.enum(ORDER_PAYMENT_STATUSES),
  totalMinor: minorUnitsSchema,
  paidMinor: z.int().min(0),
  refundedMinor: z.int().min(0),
  netMinor: minorUnitsSchema,
  remainingMinor: minorUnitsSchema,
});

export type OrderLedgerSummary = z.infer<typeof orderLedgerSummarySchema>;

/** The body of a recorded payment or refund: the entry and the order's ledger position (the entry is the original one on a replay). */
export const recordLedgerEntryResponseSchema = z.strictObject({
  entry: publicLedgerEntrySchema,
  ledger: orderLedgerSummarySchema,
});

export type RecordLedgerEntryResponse = z.infer<typeof recordLedgerEntryResponseSchema>;
