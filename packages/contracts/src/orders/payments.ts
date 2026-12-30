import { z } from 'zod';
import { PAYMENT_LEDGER_KINDS, PAYMENT_METHODS, PAYMENT_REFERENCE_MAX_LENGTH } from './constants';
import { OrderDomainError } from './errors';
import { minorUnitsSchema } from './money';
import type { OrderPaymentStatus } from './types';

/** What a seller submits to record money in or out. Actor, time and id are server-owned. */
export const recordLedgerEntryInputSchema = z.strictObject({
  kind: z.enum(PAYMENT_LEDGER_KINDS),
  amountMinor: minorUnitsSchema.min(1),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().min(1).max(PAYMENT_REFERENCE_MAX_LENGTH).optional(),
});

export type RecordLedgerEntryInput = z.infer<typeof recordLedgerEntryInputSchema>;

/** Bounded history page; the cursor is the prior page's final entry ID, scoped to this order. */
export const paymentHistoryQuerySchema = z.strictObject({
  cursor: z
    .uuid()
    .transform((value) => value.toLowerCase())
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export type PaymentHistoryQuery = z.infer<typeof paymentHistoryQuerySchema>;

/** Read-only monetary history, includes the workspace-scoped recording member, but excludes free-text evidence. */
export const paymentHistoryItemSchema = z.strictObject({
  id: z.uuid(),
  kind: z.enum(PAYMENT_LEDGER_KINDS),
  amountMinor: minorUnitsSchema.min(1),
  method: z.enum(PAYMENT_METHODS),
  recordedByMemberId: z.uuid(),
  recordedAt: z.iso.datetime(),
});

export const paymentHistoryResponseSchema = z.strictObject({
  items: z.array(paymentHistoryItemSchema),
  nextCursor: z.uuid().nullable(),
});

export type PaymentHistoryResponse = z.infer<typeof paymentHistoryResponseSchema>;

export type LedgerAmount = Pick<RecordLedgerEntryInput, 'kind' | 'amountMinor'>;

/** Sums the ledger into total paid, total refunded and the net of the two. */
export function summarizeLedger(entries: readonly LedgerAmount[]): {
  paidMinor: number;
  refundedMinor: number;
  netMinor: number;
} {
  let paidMinor = 0;
  let refundedMinor = 0;
  for (const entry of entries) {
    if (entry.kind === 'payment') {
      paidMinor += entry.amountMinor;
    } else {
      refundedMinor += entry.amountMinor;
    }
  }
  return { paidMinor, refundedMinor, netMinor: paidMinor - refundedMinor };
}

/** Payment status from the ledger alone; a zero-total order counts as paid. */
export function derivePaymentStatus(
  totalMinor: number,
  entries: readonly LedgerAmount[]
): OrderPaymentStatus {
  const { refundedMinor, netMinor } = summarizeLedger(entries);
  if (refundedMinor > 0 && netMinor === 0) {
    return 'refunded';
  }
  if (netMinor >= totalMinor) {
    return 'paid';
  }
  return netMinor > 0 ? 'partially_paid' : 'unpaid';
}

/** Remaining amount to collect on the order; never negative and never a customer-level balance. */
export function remainingMinor(totalMinor: number, entries: readonly LedgerAmount[]): number {
  return Math.max(totalMinor - summarizeLedger(entries).netMinor, 0);
}

/** Rejects a payment above the remaining amount or a refund above the net paid. */
export function assertLedgerEntryAllowed(
  totalMinor: number,
  entries: readonly LedgerAmount[],
  candidate: LedgerAmount
): void {
  const { netMinor } = summarizeLedger(entries);
  if (candidate.kind === 'payment' && netMinor + candidate.amountMinor > totalMinor) {
    throw new OrderDomainError('OVERPAYMENT', 'Payment exceeds the remaining order amount.');
  }
  if (candidate.kind === 'refund' && candidate.amountMinor > netMinor) {
    throw new OrderDomainError('REFUND_EXCEEDS_PAID', 'Refund exceeds the net amount paid.');
  }
}
