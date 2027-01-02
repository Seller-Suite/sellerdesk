import { z } from 'zod';

import { operationRecoveryKindSchema, operationRecoveryTokenSchema } from './operationRecovery';
import { createProductInputSchema } from './orders/catalogCreate';
import { createManualOrderInputSchema } from './orders/orders';
import { recordLedgerEntryInputSchema } from './orders/payments';
import { adjustStockInputSchema } from './orders/stockAdjustment';

const canonicalId = z.uuid().refine((id) => id === id.toLowerCase());

const manual = z.strictObject({
  kind: z.literal('manual_order_create'),
  input: createManualOrderInputSchema,
});
const product = z.strictObject({
  kind: z.literal('product_create'),
  input: createProductInputSchema,
});
const stock = z.strictObject({
  kind: z.literal('stock_adjustment'),
  variantId: canonicalId,
  input: adjustStockInputSchema,
});
const payment = z.strictObject({
  kind: z.literal('payment_record'),
  orderId: canonicalId,
  input: recordLedgerEntryInputSchema.extend({ kind: z.literal('payment') }),
});
const refund = z.strictObject({
  kind: z.literal('refund_record'),
  orderId: canonicalId,
  input: recordLedgerEntryInputSchema.extend({ kind: z.literal('refund') }),
});
export const registeredWriterCommandSchema = z.discriminatedUnion('kind', [
  manual,
  product,
  stock,
  payment,
  refund,
]);

const envelope = { ...operationRecoveryTokenSchema.shape, expectedMemberId: canonicalId };
export const registeredWriterRequestSchema = z.discriminatedUnion('kind', [
  manual.extend(envelope),
  product.extend(envelope),
  stock.extend(envelope),
  payment.extend(envelope),
  refund.extend(envelope),
]);

// A successful transport acknowledgement is not an authoritative receipt.
export const registeredWriterAckSchema = operationRecoveryTokenSchema.extend({
  kind: operationRecoveryKindSchema,
  workspaceId: canonicalId,
  memberId: canonicalId,
  ack: z.literal('dispatched'),
});

export type RegisteredWriterCommand = z.input<typeof registeredWriterCommandSchema>;
export type RegisteredWriterRequest = z.input<typeof registeredWriterRequestSchema>;
export type RegisteredWriterAck = z.output<typeof registeredWriterAckSchema>;

export type RegisteredWriterParsedRequest = z.output<typeof registeredWriterRequestSchema>;
