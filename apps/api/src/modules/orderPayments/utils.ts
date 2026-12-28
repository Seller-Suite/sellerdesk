import { createHash } from 'node:crypto';

import {
  OrderDomainError,
  recordLedgerEntryInputSchema,
  remainingMinor,
  summarizeLedger,
  type LedgerAmount,
  type OrderPaymentStatus,
  type RecordLedgerEntryInput,
} from '@repo/contracts';
import type { orderPaymentEntries } from '@repo/database';

import { LEDGER_DB_CONSTRAINTS, LEDGER_MESSAGES, POSTGRES_CHECK_VIOLATION } from './constants';
import { LedgerRequestError } from './errors';
import type { OrderLedgerSummary, PublicLedgerEntry } from './types';

/** Parses the entry input against the strict contract schema and reports each bad field. */
export function parseLedgerEntryInput(input: unknown): RecordLedgerEntryInput {
  const parsed = recordLedgerEntryInputSchema.safeParse(input);
  if (parsed.success) {
    return parsed.data;
  }
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    fields[issue.path.join('.') || 'input'] ??= LEDGER_MESSAGES.VALIDATION_FAILED;
  }
  throw new LedgerRequestError('validation_failed', fields);
}

/** Builds the deterministic string a request is hashed from: fixed key order, absent reference as null. */
export function canonicalizeLedgerEntryInput(input: RecordLedgerEntryInput): string {
  return JSON.stringify([input.kind, input.amountMinor, input.method, input.reference ?? null]);
}

/** Hashes workspace, acting member, order and canonical entry, so only the same request can replay a key. */
export function hashLedgerRequest(
  workspaceId: string,
  memberId: string,
  orderId: string,
  input: RecordLedgerEntryInput
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        workspaceId.toLowerCase(),
        memberId.toLowerCase(),
        orderId.toLowerCase(),
        canonicalizeLedgerEntryInput(input),
      ])
    )
    .digest('hex');
}

/** Builds the caller-facing entry from a stored row with an explicit allowlist. */
export function toPublicLedgerEntry(
  row: typeof orderPaymentEntries.$inferSelect
): PublicLedgerEntry {
  return {
    id: row.id,
    orderId: row.orderId,
    kind: row.kind,
    amountMinor: row.amountMinor,
    method: row.method,
    reference: row.reference,
    recordedByMemberId: row.recordedByMemberId,
    recordedAt: row.recordedAt.toISOString(),
  };
}

/** Summarises the order's ledger; the status is the database's own (trigger-derived) value, not recomputed here. */
export function toLedgerSummary(
  paymentStatus: OrderPaymentStatus,
  totalMinor: number,
  entries: readonly LedgerAmount[]
): OrderLedgerSummary {
  const { paidMinor, refundedMinor, netMinor } = summarizeLedger(entries);
  return {
    paymentStatus,
    totalMinor,
    paidMinor,
    refundedMinor,
    netMinor,
    remainingMinor: remainingMinor(totalMinor, entries),
  };
}

/** Reads a string property from a Postgres error, looking through Drizzle's wrapper error. */
function readPgField(error: unknown, field: 'code' | 'constraint_name'): string | undefined {
  const direct = (error as Record<string, unknown> | null)?.[field];
  const wrapped = ((error as { cause?: Record<string, unknown> } | null)?.cause ?? {})[field];
  const value = typeof direct === 'string' ? direct : wrapped;
  return typeof value === 'string' ? value : undefined;
}

/** Turns a ledger-trigger violation into the same domain error the service raises itself; anything else passes through. */
export function mapLedgerDatabaseError(error: unknown): unknown {
  if (readPgField(error, 'code') !== POSTGRES_CHECK_VIOLATION) {
    return error;
  }
  const constraint = readPgField(error, 'constraint_name');
  if (constraint === LEDGER_DB_CONSTRAINTS.OVERPAYMENT) {
    return new OrderDomainError('OVERPAYMENT', 'Payment exceeds the remaining order amount.');
  }
  if (constraint === LEDGER_DB_CONSTRAINTS.REFUND_EXCEEDS_PAID) {
    return new OrderDomainError('REFUND_EXCEEDS_PAID', 'Refund exceeds the net amount paid.');
  }
  return error;
}
