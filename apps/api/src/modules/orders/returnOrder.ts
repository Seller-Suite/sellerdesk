import {
  assertReturnStatusTransition,
  OrderDomainError,
  type OrderReturnStatus,
} from '@repo/contracts';
import { orders, type Database } from '@repo/database';
import { and, eq, sql } from 'drizzle-orm';

import {
  ORDER_MESSAGES,
  ORDER_RETURN_APPROVE_PERMISSION,
  ORDER_RETURN_CLOSE_PERMISSION,
  ORDER_RETURN_RECEIVE_PERMISSION,
  ORDER_RETURN_REJECT_PERMISSION,
  ORDER_RETURN_REQUEST_PERMISSION,
  ORDER_RETURN_STATUS_FIELD,
} from './constants';
import { OrderRequestError } from './errors';
import { classifyLedger, loadLineMovements, lockOrderWithItems } from './fulfilOrder';
import type { ReturnStepRequest, ReturnStepResult, Tx } from './types';
import { authorizeOrderActor, toMemberVisibleOrder } from './utils';

type OrderRow = typeof orders.$inferSelect;

/** One return step: the status it needs, the status it sets, the permission it needs and the message a refusal reports. */
type ReturnStep = {
  from: OrderReturnStatus;
  to: OrderReturnStatus;
  permission: typeof ORDER_RETURN_REQUEST_PERMISSION;
  refusal: string;
};

/** A customer return is requested on a delivered or returned-to-origin parcel that has no return yet. */
const REQUEST_STEP: ReturnStep = {
  from: 'none',
  to: 'requested',
  permission: ORDER_RETURN_REQUEST_PERMISSION,
  refusal: ORDER_MESSAGES.RETURN_NOT_REQUESTABLE,
};

/** A requested return is approved; receipt and closing are separate, later steps. */
const APPROVE_STEP: ReturnStep = {
  from: 'requested',
  to: 'approved',
  permission: ORDER_RETURN_APPROVE_PERMISSION,
  refusal: ORDER_MESSAGES.RETURN_NOT_DECIDABLE,
};

/** An approved return is marked received; the order status stays as it is and nothing is restocked. */
const RECEIVE_STEP: ReturnStep = {
  from: 'approved',
  to: 'received',
  permission: ORDER_RETURN_RECEIVE_PERMISSION,
  refusal: ORDER_MESSAGES.RETURN_NOT_RECEIVABLE,
};

/** A received return is closed; closed is terminal, and closing does not restock or refund. */
const CLOSE_STEP: ReturnStep = {
  from: 'received',
  to: 'closed',
  permission: ORDER_RETURN_CLOSE_PERMISSION,
  refusal: ORDER_MESSAGES.RETURN_NOT_CLOSABLE,
};

/** A requested return is rejected; rejected is terminal. */
const REJECT_STEP: ReturnStep = {
  from: 'requested',
  to: 'rejected',
  permission: ORDER_RETURN_REJECT_PERMISSION,
  refusal: ORDER_MESSAGES.RETURN_NOT_DECIDABLE,
};

/** Sets the return status in one UPDATE guarded on all three prior states, so a concurrent change is never overwritten, and bumps the order version. */
async function applyReturnStep(tx: Tx, order: OrderRow, to: OrderReturnStatus): Promise<OrderRow> {
  const [moved] = await tx
    .update(orders)
    .set({ returnStatus: to, version: sql`${orders.version} + 1`, updatedAt: sql`now()` })
    .where(
      and(
        eq(orders.workspaceId, order.workspaceId),
        eq(orders.id, order.id),
        eq(orders.status, order.status),
        eq(orders.fulfilmentStatus, order.fulfilmentStatus),
        eq(orders.returnStatus, order.returnStatus)
      )
    )
    .returning();
  if (!moved) {
    throw new Error('order_state_changed');
  }
  return moved;
}

/** Authorises the actor, locks the order and moves its return status one step, verifying the deducted ledger and writing no stock and no payment. */
async function returnStepInTransaction(
  tx: Tx,
  request: ReturnStepRequest,
  step: ReturnStep
): Promise<ReturnStepResult> {
  const canReadInbox = await authorizeOrderActor(tx, request, step.permission);
  const { order, items } = await lockOrderWithItems(tx, request);
  const movements = await loadLineMovements(tx, request.workspaceId, items);

  // A replay is only the exact target return status, and the deducted stock must still be recorded as deducted.
  if (order.returnStatus === step.to) {
    if (classifyLedger(items, movements, true) !== 'deducted') {
      throw new Error('order_ledger_inconsistent');
    }
    return {
      order: toMemberVisibleOrder(order, items, request.permissions, canReadInbox),
      replayed: true,
    };
  }
  try {
    assertReturnStatusTransition(
      {
        status: order.status,
        fulfilmentStatus: order.fulfilmentStatus,
        returnStatus: order.returnStatus,
      },
      step.to
    );
  } catch (error) {
    if (error instanceof OrderDomainError) {
      throw new OrderRequestError('validation_failed', {
        [ORDER_RETURN_STATUS_FIELD]: step.refusal,
      });
    }
    throw error;
  }
  if (classifyLedger(items, movements, true) !== 'deducted') {
    throw new Error('order_ledger_inconsistent');
  }
  const moved = await applyReturnStep(tx, order, step.to);
  return {
    order: toMemberVisibleOrder(moved, items, request.permissions, canReadInbox),
    replayed: false,
  };
}

/** Checks the caller's permission, then runs one return step in its own transaction. */
async function runReturnStep(
  db: Database,
  request: ReturnStepRequest,
  step: ReturnStep
): Promise<ReturnStepResult> {
  if (!request.permissions.includes(step.permission)) {
    throw new OrderRequestError('forbidden');
  }
  return db.transaction((tx) => returnStepInTransaction(tx, request, step));
}

/**
 * Records a customer return request on a delivered or returned-to-origin order in one transaction: the return
 * status moves from none to requested and nothing else changes except the order version. The acting member is
 * re-checked and share-locked first, the order is found only inside the workspace and locked, and every line
 * must hold its reservation and exactly one deduction. No stock is restocked and no payment is refunded. Only
 * the exact requested state replays; a first request on any other order, or after a decided return, is refused.
 */
export async function requestReturn(
  db: Database,
  request: ReturnStepRequest
): Promise<ReturnStepResult> {
  return runReturnStep(db, request, REQUEST_STEP);
}

/**
 * Approves a requested return in one transaction (requested to approved), with the same actor, workspace,
 * lock and ledger checks as the request. Nothing is received, restocked or refunded; those are later steps.
 * Only the exact approved state replays; a return that was never requested, was rejected, or is further along
 * is refused.
 */
export async function approveReturn(
  db: Database,
  request: ReturnStepRequest
): Promise<ReturnStepResult> {
  return runReturnStep(db, request, APPROVE_STEP);
}

/**
 * Rejects a requested return in one transaction (requested to rejected, terminal), with the same checks as the
 * approval. Stock and payments are untouched. Only the exact rejected state replays; approving or rejecting
 * a decided return is refused.
 */
export async function rejectReturn(
  db: Database,
  request: ReturnStepRequest
): Promise<ReturnStepResult> {
  return runReturnStep(db, request, REJECT_STEP);
}

/**
 * Marks an approved return received in one transaction (approved to received), with the same actor, workspace,
 * lock and deducted-ledger checks as the earlier return steps. Only the return status and the order version
 * change: the order status stays delivered or shipped, no stock is restocked (inspection and restock are a
 * separate, later step) and no payment is refunded. Only the exact received state replays; a return that was
 * never approved, was rejected, or is already closed is refused.
 */
export async function receiveReturn(
  db: Database,
  request: ReturnStepRequest
): Promise<ReturnStepResult> {
  return runReturnStep(db, request, RECEIVE_STEP);
}

/**
 * Closes a received return in one transaction (received to closed, terminal), with the same checks. Closing
 * writes no stock and no payment, so it is also how goods are written off without restock. Only the exact
 * closed state replays; a return that is not yet received is refused.
 */
export async function closeReturn(
  db: Database,
  request: ReturnStepRequest
): Promise<ReturnStepResult> {
  return runReturnStep(db, request, CLOSE_STEP);
}
