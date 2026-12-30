import type { CreateOrderOutcome } from '@repo/api-client';
import {
  canonicalizeCreateOrderInput,
  derivePaymentStatus,
  ORDER_NUMBER_PATTERN,
  type CreateManualOrderInput,
} from '@repo/contracts';

/**
 * Correlates a parsed receipt to the submitted immutable snapshot, not to a catalog price estimate.
 * 0016/0021 orders_guard_update fixes customer, conversation, currency, method, addresses, shipping
 * and totals; order items are append-only. Notes and lifecycle can change after creation, so a replay
 * accepts those changes. A malformed/mismatched success is ambiguous, not proof no order was written.
 */
export function receiptMatchesInput(
  input: CreateManualOrderInput,
  { order, replayed }: CreateOrderOutcome
): boolean {
  if (!ORDER_NUMBER_PATTERN.test(order.orderNumber)) return false;
  if (
    !replayed &&
    (order.status !== 'new' ||
      order.version !== 1 ||
      order.fulfilmentStatus !== 'unfulfilled' ||
      order.returnStatus !== 'none' ||
      order.paymentStatus !== derivePaymentStatus(order.totals.totalMinor, []))
  ) {
    return false;
  }
  try {
    const expected = {
      ...input,
      customerId: input.customerId.toLowerCase(),
      conversationId: input.conversationId?.toLowerCase(),
      lines: input.lines.map((line) => ({ ...line, variantId: line.variantId.toLowerCase() })),
      // The create service writes the submitted notes, but the DB permits later note edits.
      notes: replayed ? undefined : input.notes,
    };
    const observed = {
      customerId: order.customerId.toLowerCase(),
      conversationId: order.conversationId?.toLowerCase(),
      currency: input.currency === undefined ? undefined : order.currency,
      lines: order.items.map((line, index) => ({
        variantId: line.variantId.toLowerCase(),
        quantity: line.quantity,
        discountMinor: line.discountMinor,
        // Only an explicit override is part of the request. Otherwise the server owns pricing.
        unitPriceMinor:
          input.lines[index]?.unitPriceMinor === undefined ? undefined : line.unitPriceMinor,
      })),
      fulfilmentMethod: order.fulfilmentMethod,
      shippingMinor: order.totals.shippingMinor,
      shippingAddress: order.shippingAddress ?? undefined,
      notes: replayed ? undefined : (order.notes ?? undefined),
    };
    return canonicalizeCreateOrderInput(expected) === canonicalizeCreateOrderInput(observed);
  } catch {
    // A receipt with inconsistent address/method or other invalid request fields is not authoritative.
    return false;
  }
}
