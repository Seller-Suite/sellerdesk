import { z } from 'zod';

import { MAX_MINOR_UNITS, STOCK_LEDGER_KINDS, STOCK_REASON_MAX_LENGTH } from '../orders/constants';
import {
  STOCK_HISTORY_CURSOR_MAX_LENGTH,
  STOCK_HISTORY_CURSOR_MESSAGE,
  STOCK_HISTORY_CURSOR_PATTERN,
  STOCK_HISTORY_DEFAULT_LIMIT,
  STOCK_HISTORY_MAX_LIMIT,
  STOCK_HISTORY_SOURCES,
} from './constants';

export type StockHistorySource = (typeof STOCK_HISTORY_SOURCES)[number];

const optionalId = z
  .uuid()
  .transform((value) => value.toLowerCase())
  .optional();
const optionalInstant = z.iso
  .datetime()
  // PostgreSQL's AD date input has no year zero, unlike ISO 8601 and Date.
  .refine((value) => !value.startsWith('0000-'), 'Use a year from 0001 onward.')
  .refine((value) => !/\.\d{4,}/.test(value), 'Use at most millisecond precision.')
  .optional();
const cursorToken = z
  .string()
  .max(STOCK_HISTORY_CURSOR_MAX_LENGTH, STOCK_HISTORY_CURSOR_MESSAGE)
  .regex(STOCK_HISTORY_CURSOR_PATTERN, STOCK_HISTORY_CURSOR_MESSAGE);

/**
 * Bounded, filtered page of one workspace's stock ledger, newest first. The cursor is an opaque token the
 * server returns for the same workspace and filters; callers should not construct it. The workspace
 * comes from the session, never from the query. The checksum is not authentication: the server
 * authorizes current membership, workspace, filters and anchor independently.
 */
export const stockHistoryQuerySchema = z
  .strictObject({
    cursor: cursorToken.optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(STOCK_HISTORY_MAX_LIMIT)
      .default(STOCK_HISTORY_DEFAULT_LIMIT),
    productId: optionalId,
    variantId: optionalId,
    /** Inclusive lower bound on when the movement was recorded. */
    from: optionalInstant,
    /** Exclusive upper bound on when the movement was recorded. */
    to: optionalInstant,
  })
  .refine((query) => !query.from || !query.to || Date.parse(query.from) < Date.parse(query.to), {
    message: 'The start must be before the end.',
    path: ['from'],
  });

export type StockHistoryQuery = z.infer<typeof stockHistoryQuerySchema>;

const signedCount = z.int().min(-MAX_MINOR_UNITS).max(MAX_MINOR_UNITS);

/** The catalog variant a movement belongs to, as the catalog shows it now (not a snapshot). */
export const stockHistoryVariantSchema = z.strictObject({
  id: z.uuid(),
  productId: z.uuid(),
  productName: z.string(),
  variantLabel: z.string().nullable(),
  sku: z.string().nullable(),
});

/** The order a movement was made for; only present when the caller may read orders. */
export const stockHistoryOrderSchema = z.strictObject({
  id: z.uuid(),
  orderNumber: z.string(),
});

export const stockHistoryActorSchema = z.strictObject({
  memberId: z.uuid(),
  displayName: z.string(),
});

/**
 * One ledger row. The deltas are exact: they follow from the kind and quantity of the row alone. Stock
 * levels before and after are always null because the ledger stores no balance and orders rows by the
 * time its transaction started, so a running level would be a guess; they are never estimated.
 */
export const stockHistoryItemSchema = z
  .strictObject({
    id: z.uuid(),
    kind: z.enum(STOCK_LEDGER_KINDS),
    source: z.enum(STOCK_HISTORY_SOURCES),
    occurredAt: z.iso.datetime(),
    variant: stockHistoryVariantSchema,
    onHandDelta: signedCount,
    reservedDelta: signedCount,
    availableDelta: signedCount,
    availableBefore: z.null(),
    availableAfter: z.null(),
    order: stockHistoryOrderSchema.nullable(),
    actor: stockHistoryActorSchema.nullable(),
    note: z.string().min(1).max(STOCK_REASON_MAX_LENGTH).nullable(),
  })
  .refine((item) => item.availableDelta === item.onHandDelta - item.reservedDelta, {
    message: 'The available change must be the on-hand change less the reserved change.',
  });

/** Which optional fields this caller may see, so a null is never mistaken for "not recorded". */
export const stockHistoryAccessSchema = z.strictObject({
  order: z.boolean(),
  actor: z.boolean(),
  note: z.boolean(),
});

export const stockHistoryResponseSchema = z
  .strictObject({
    items: z.array(stockHistoryItemSchema).max(STOCK_HISTORY_MAX_LIMIT),
    nextCursor: cursorToken.nullable(),
    access: stockHistoryAccessSchema,
  })
  .refine(
    ({ items, access }) =>
      items.every(
        (item) =>
          (access.order || item.order === null) &&
          (access.actor || item.actor === null) &&
          (access.note || item.note === null)
      ),
    { message: 'The response contains fields not allowed by its access flags.' }
  );

export type StockHistoryItem = z.infer<typeof stockHistoryItemSchema>;
export type StockHistoryAccess = z.infer<typeof stockHistoryAccessSchema>;
export type StockHistoryResponse = z.infer<typeof stockHistoryResponseSchema>;

/** The movement kinds the ledger holds, as a ledger row carries them. */
export type StockHistoryKind = (typeof STOCK_LEDGER_KINDS)[number];

/**
 * Signed on-hand and reserved change of one ledger row: reserve and release move reserved only, a
 * deduct lowers both, a restock raises on-hand, and an adjustment's quantity is already signed.
 */
export function stockMovementDeltas(
  kind: StockHistoryKind,
  quantity: number
): { onHandDelta: number; reservedDelta: number; availableDelta: number } {
  const onHandDelta =
    kind === 'deduct' ? -quantity : kind === 'restock' || kind === 'adjustment' ? quantity : 0;
  const reservedDelta =
    kind === 'reserve' ? quantity : kind === 'release' || kind === 'deduct' ? -quantity : 0;
  return { onHandDelta, reservedDelta, availableDelta: onHandDelta - reservedDelta };
}

/** Whether a ledger kind is an order's own movement rather than a manual correction. */
export function stockHistorySource(kind: StockHistoryKind): StockHistorySource {
  return kind === 'adjustment' ? 'manual_adjustment' : 'order';
}
