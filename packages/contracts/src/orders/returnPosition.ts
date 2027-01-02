import { z } from 'zod';

import { ORDER_FULFILMENT_STATUSES, ORDER_RETURN_STATUSES, ORDER_STATUSES } from './constants';

/**
 * How the order's stock record reads for return purposes: `not_deducted` means no line was deducted at
 * shipment (not shipped yet, or cancelled), `deducted` means every line was deducted (restocks included),
 * and `inconsistent` means the record does not match the order lines, so no restock is offered.
 */
export const RETURN_POSITION_LEDGER_STATES = ['not_deducted', 'deducted', 'inconsistent'] as const;

export type ReturnPositionLedgerState = (typeof RETURN_POSITION_LEDGER_STATES)[number];

/** One order line's return position: what shipment deducted and what a restock put back, if one was recorded. */
export const returnPositionLineSchema = z.strictObject({
  orderItemId: z.uuid(),
  orderedQuantity: z.number().int().positive(),
  /** Units deducted at shipment; zero until the line ships, or while the stock record is not trusted. */
  deductedQuantity: z.number().int().nonnegative(),
  /** Units an inspected restock put back; null when no restock was recorded. A line is restocked once. */
  restockedQuantity: z.number().int().positive().nullable(),
});

export type ReturnPositionLine = z.infer<typeof returnPositionLineSchema>;

/**
 * The return and restock position of one order, read from its own records: the three independent states,
 * the per-line stock record and whether a restock is open now. It carries no stock level, payment, refund
 * or balance figure; a return or restock never implies a refund.
 */
export const returnPositionResponseSchema = z.strictObject({
  orderId: z.uuid(),
  orderVersion: z.number().int().positive(),
  status: z.enum(ORDER_STATUSES),
  fulfilmentStatus: z.enum(ORDER_FULFILMENT_STATUSES),
  returnStatus: z.enum(ORDER_RETURN_STATUSES),
  ledger: z.enum(RETURN_POSITION_LEDGER_STATES),
  /** True only for a received return with a consistent stock record and at least one line not yet restocked. */
  restockOpen: z.boolean(),
  lines: z.array(returnPositionLineSchema).min(1),
});

export type ReturnPositionResponse = z.infer<typeof returnPositionResponseSchema>;

// Actor-bound read at the actual order detail opening. Expected IDs are preconditions,
// never authority; the response attests the server-accepted workspace/member/user.
export const actorBoundReturnPositionRequestSchema = z.strictObject({
  expectedMemberId: z.uuid().refine((value) => value === value.toLowerCase()),
  expectedUserId: z.uuid().refine((value) => value === value.toLowerCase()),
});

export const actorBoundReturnPositionResponseSchema = z.strictObject({
  workspaceId: z.uuid(),
  memberId: z.uuid(),
  userId: z.uuid(),
  position: returnPositionResponseSchema,
});

export type ActorBoundReturnPositionResponse = z.infer<
  typeof actorBoundReturnPositionResponseSchema
>;
