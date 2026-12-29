import { z } from 'zod';
import {
  ORDER_CURSOR_MAX_LENGTH,
  ORDER_FULFILMENT_STATUSES,
  ORDER_LIST_DEFAULT_LIMIT,
  ORDER_LIST_MAX_LIMIT,
  ORDER_NUMBER_PATTERN,
  ORDER_PAYMENT_STATUSES,
  ORDER_RETURN_STATUSES,
  ORDER_STATUSES,
  ORDER_TERMINAL_STATUSES,
} from './constants';
import { minorUnitsSchema, orderCurrencySchema } from './money';
import { publicOrderSchema } from './orders';
import { remainingMinor, summarizeLedger } from './payments';
import type { OrderStatus } from './types';

/**
 * Filters and paging for the order list. Every filter is optional and exact; the workspace comes
 * from the path and the session, never from the query. Unknown keys are rejected.
 */
export const listOrdersQuerySchema = z
  .strictObject({
    status: z.enum(ORDER_STATUSES).optional(),
    paymentStatus: z.enum(ORDER_PAYMENT_STATUSES).optional(),
    fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES).optional(),
    returnStatus: z.enum(ORDER_RETURN_STATUSES).optional(),
    customerId: z
      .uuid()
      .transform((value) => value.toLowerCase())
      .optional(),
    orderNumber: z
      .string()
      .trim()
      .toUpperCase()
      .regex(ORDER_NUMBER_PATTERN, 'Use the full order number, such as ORD-000123.')
      .optional(),
    createdFrom: z.iso.datetime({ offset: true }).optional(),
    createdTo: z.iso.datetime({ offset: true }).optional(),
    cursor: z
      .string()
      .min(1)
      .max(ORDER_CURSOR_MAX_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/, 'Cursor must be base64url')
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ORDER_LIST_MAX_LIMIT)
      .default(ORDER_LIST_DEFAULT_LIMIT),
  })
  .refine(
    (query) =>
      query.createdFrom === undefined ||
      query.createdTo === undefined ||
      Date.parse(query.createdFrom) < Date.parse(query.createdTo),
    { message: 'createdFrom must be earlier than createdTo.', path: ['createdFrom'] }
  );

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;

/** A bounded literal substring; three letters/digits ensure a meaningful indexable search. */
export const orderSearchTextSchema = z
  .string()
  .max(128)
  .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), {
    message: 'Control characters are not allowed.',
  })
  .trim()
  .min(3)
  .refine((value) => (value.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 3, {
    message: 'Enter at least three letters or digits without control characters.',
  });

/** Body-only order search, using the same exact filters and page size as the legacy GET. */
export const searchOrdersBodySchema = listOrdersQuerySchema.safeExtend({
  search: orderSearchTextSchema,
  limit: z.number().int().min(1).max(ORDER_LIST_MAX_LIMIT).default(ORDER_LIST_DEFAULT_LIMIT),
});

export type SearchOrdersBody = z.infer<typeof searchOrdersBodySchema>;

/** Money in and out of one order, read from the ledger; per order, never a customer-level balance. */
export const orderPaymentSummarySchema = z.strictObject({
  // Gross paid and refunded add up every ledger entry, so repeated pay and refund cycles may pass the single-amount cap.
  paidMinor: z.int().min(0),
  refundedMinor: z.int().min(0),
  netPaidMinor: minorUnitsSchema,
  remainingMinor: minorUnitsSchema,
});

export type OrderPaymentSummary = z.infer<typeof orderPaymentSummarySchema>;

/** True for a cancelled or returned order, which no later move can reopen. */
function isTerminalOrderStatus(orderStatus: OrderStatus): boolean {
  return (ORDER_TERMINAL_STATUSES as readonly OrderStatus[]).includes(orderStatus);
}

/**
 * Builds the payment summary from the ledger sums, reusing the ledger rules so list and detail agree with the trigger.
 * A cancelled or returned order is terminal and has nothing left to collect, so its remainingMinor is 0;
 * netPaidMinor and the paid and refunded sums still show what the ledger holds. Only this public read changes: the ledger guards keep the plain remainingMinor.
 */
export function toOrderPaymentSummary(
  totalMinor: number,
  paidMinor: number,
  refundedMinor: number,
  orderStatus: OrderStatus
): OrderPaymentSummary {
  const entries = [
    { kind: 'payment', amountMinor: paidMinor },
    { kind: 'refund', amountMinor: refundedMinor },
  ] as const;
  return orderPaymentSummarySchema.parse({
    paidMinor,
    refundedMinor,
    netPaidMinor: summarizeLedger(entries).netMinor,
    remainingMinor: isTerminalOrderStatus(orderStatus) ? 0 : remainingMinor(totalMinor, entries),
  });
}

/** One row of the order list: the four states, the total and the payment summary; no lines, address or notes. */
export const orderListItemSchema = z.strictObject({
  id: z.uuid(),
  orderNumber: publicOrderSchema.shape.orderNumber,
  customerId: z.uuid(),
  conversationId: z.uuid().nullable(),
  currency: orderCurrencySchema,
  status: publicOrderSchema.shape.status,
  paymentStatus: publicOrderSchema.shape.paymentStatus,
  fulfilmentStatus: publicOrderSchema.shape.fulfilmentStatus,
  returnStatus: publicOrderSchema.shape.returnStatus,
  lineCount: z.int().min(1),
  unitCount: z.int().min(1),
  totalMinor: minorUnitsSchema,
  payment: orderPaymentSummarySchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export type OrderListItem = z.infer<typeof orderListItemSchema>;

/** A page of orders, newest first. `nextCursor` is opaque and null on the last page. */
export const listOrdersResponseSchema = z.strictObject({
  items: z.array(orderListItemSchema),
  nextCursor: z.string().nullable(),
});

export type ListOrdersResponse = z.infer<typeof listOrdersResponseSchema>;

/** The public order with its immutable line snapshots plus the payment summary. */
export const orderDetailSchema = publicOrderSchema.extend({
  payment: orderPaymentSummarySchema,
});

export type OrderDetail = z.infer<typeof orderDetailSchema>;
