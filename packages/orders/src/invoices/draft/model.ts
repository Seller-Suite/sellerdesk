import type { ApiClient } from '@repo/api-client';
import {
  calculateLineAmounts,
  calculateOrderTotals,
  derivePaymentStatus,
  orderDetailSchema,
  invoiceDraftOrderSchema,
  type InvoiceDraftOrder,
  toOrderPaymentSummary,
  type OrderDetail,
  type Permission,
} from '@repo/contracts';

/** Issuance is not part of this preview. Data comes from the existing authorized order detail. */
export type InvoiceDraftPreview = {
  orderId: string;
  orderVersion: number;
  orderNumber: string;
  currency: OrderDetail['currency'];
  items: Pick<
    OrderDetail['items'][number],
    | 'lineId'
    | 'productName'
    | 'variantLabel'
    | 'quantity'
    | 'unitPriceMinor'
    | 'discountMinor'
    | 'taxMinor'
    | 'totalMinor'
  >[];
  totals: OrderDetail['totals'];
  remainingMinor: number;
};

/**
 * Validate against existing order rules, then return ONLY the original server values.
 * No customer/address/notes, new tax rules, invoice numbers, seller legal identity or issuance.
 */
export function buildInvoiceDraftPreview(input: unknown): InvoiceDraftPreview | null {
  const parsed = orderDetailSchema.safeParse(input);
  if (!parsed.success) return null;
  return buildValidatedInvoiceDraftPreview(parsed.data);
}

/** Dedicated actor-attested transport projection: no full OrderDetail reconstruction or fallback. */
export function buildProjectedInvoiceDraftPreview(input: unknown): InvoiceDraftPreview | null {
  const parsed = invoiceDraftOrderSchema.safeParse(input);
  return parsed.success ? buildValidatedInvoiceDraftPreview(parsed.data) : null;
}

function buildValidatedInvoiceDraftPreview(order: InvoiceDraftOrder): InvoiceDraftPreview | null {
  if (new Set(order.items.map((line) => line.lineId)).size !== order.items.length) return null;
  try {
    for (const line of order.items) {
      const amounts = calculateLineAmounts(line);
      if (
        amounts.grossMinor !== line.grossMinor ||
        amounts.netMinor !== line.netMinor ||
        amounts.taxMinor !== line.taxMinor ||
        amounts.totalMinor !== line.totalMinor
      ) {
        return null;
      }
    }
    const totals = calculateOrderTotals(order.items, order.totals.shippingMinor);
    if (
      totals.subtotalMinor !== order.totals.subtotalMinor ||
      totals.discountMinor !== order.totals.discountMinor ||
      totals.taxMinor !== order.totals.taxMinor ||
      totals.totalMinor !== order.totals.totalMinor
    ) {
      return null;
    }
    const payment = toOrderPaymentSummary(
      order.totals.totalMinor,
      order.payment.paidMinor,
      order.payment.refundedMinor,
      order.status
    );
    if (
      payment.netPaidMinor > totals.totalMinor ||
      payment.netPaidMinor !== order.payment.netPaidMinor ||
      payment.remainingMinor !== order.payment.remainingMinor ||
      derivePaymentStatus(totals.totalMinor, [
        { kind: 'payment', amountMinor: payment.paidMinor },
        { kind: 'refund', amountMinor: payment.refundedMinor },
      ]) !== order.paymentStatus
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return {
    orderId: order.id,
    orderVersion: order.version,
    orderNumber: order.orderNumber,
    currency: order.currency,
    items: order.items.map(
      ({
        lineId,
        productName,
        variantLabel,
        quantity,
        unitPriceMinor,
        discountMinor,
        taxMinor,
        totalMinor,
      }) => ({
        lineId,
        productName,
        variantLabel,
        quantity,
        unitPriceMinor,
        discountMinor,
        taxMinor,
        totalMinor,
      })
    ),
    totals: order.totals,
    remainingMinor: order.payment.remainingMinor,
  };
}

/**
 * Opaque reference identity issued by the eventual authoritative order host once per settled
 * session/member/workspace/order opening. Never reconstruct or recycle it on A→B→A.
 */
export type InvoiceDraftIdentity = Readonly<{
  client: ApiClient;
  sessionId: string;
  userId: string;
  memberId: string;
  workspaceId: string;
  orderId: string;
}>;

export type InvoiceDraftOpening = InvoiceDraftIdentity & Readonly<{ epoch: number }>;

export type InvoiceDraftReadSnapshot =
  | { state: 'unavailable' }
  | {
      state: 'ready';
      opening: InvoiceDraftOpening;
      permissions: readonly Permission[];
      order: OrderDetail;
    }
  | {
      state: 'projected';
      opening: InvoiceDraftOpening;
      permissions: readonly Permission[];
      order: InvoiceDraftOrder;
    };

/**
 * Staged integration seam, not an authorization source. The actual order host must subscribe to
 * current actor, connectivity, focus and order read proof; return unavailable synchronously
 * when pending/refetching/refused/offline/retired. Snapshots are immutable and stable until changed.
 */
export type InvoiceDraftReadSource = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => InvoiceDraftReadSnapshot;
  /** Monotonic, independently of any cached response. Advance synchronously on retirement. */
  getEpoch: () => number;
};

export function readInvoiceDraftPreview(
  snapshot: InvoiceDraftReadSnapshot,
  opening: InvoiceDraftOpening,
  currentEpoch: number
): InvoiceDraftPreview | null {
  if (
    (snapshot.state !== 'ready' && snapshot.state !== 'projected') ||
    snapshot.opening !== opening ||
    opening.epoch !== currentEpoch ||
    !Number.isSafeInteger(currentEpoch) ||
    currentEpoch < 1 ||
    !opening.client ||
    !opening.sessionId ||
    !opening.userId ||
    !opening.memberId ||
    !opening.workspaceId ||
    !opening.orderId ||
    !snapshot.permissions.includes('orders.read') ||
    snapshot.order.id !== opening.orderId
  ) {
    return null;
  }
  return snapshot.state === 'projected'
    ? buildProjectedInvoiceDraftPreview(snapshot.order)
    : buildInvoiceDraftPreview(snapshot.order);
}

/**
 * A staged source controller. The future authoritative host must retire it synchronously on
 * actor/session/client/selection/order/focus/connectivity loss, pending/refetch or refusal.
 * Captured results from a retired opening can never republish; no fetch or auth is performed here.
 */
export function createInvoiceDraftReadController() {
  let epoch = 0;
  let current: InvoiceDraftOpening | null = null;
  let snapshot: InvoiceDraftReadSnapshot = { state: 'unavailable' };
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  const retire = () => {
    epoch += 1;
    current = null;
    snapshot = { state: 'unavailable' };
    notify();
  };
  const source: InvoiceDraftReadSource = {
    getSnapshot: () => snapshot,
    getEpoch: () => epoch,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  function publishSnapshot(
    next: Extract<InvoiceDraftReadSnapshot, { state: 'ready' | 'projected' }>
  ): boolean {
    if (current !== next.opening || epoch !== next.opening.epoch) return false;
    if (!readInvoiceDraftPreview(next, next.opening, epoch)) {
      retire();
      return false;
    }
    snapshot = next;
    notify();
    return true;
  }
  return {
    source,
    retire,
    beginOpening(identity: InvoiceDraftIdentity): InvoiceDraftOpening {
      epoch += 1;
      const opening = Object.freeze({ ...identity, epoch });
      current = opening;
      snapshot = { state: 'unavailable' };
      notify();
      return opening;
    },
    publish(
      opening: InvoiceDraftOpening,
      permissions: readonly Permission[],
      order: OrderDetail
    ): boolean {
      return publishSnapshot({ state: 'ready', opening, permissions, order });
    },
    publishProjection(
      opening: InvoiceDraftOpening,
      permissions: readonly Permission[],
      order: InvoiceDraftOrder
    ): boolean {
      // Strict parsing strips nothing: a response with private or unexpected fields is rejected.
      if (current !== opening || epoch !== opening.epoch) return false;
      const parsed = invoiceDraftOrderSchema.safeParse(order);
      if (!parsed.success) {
        retire();
        return false;
      }
      return publishSnapshot({
        state: 'projected',
        opening,
        permissions,
        order: parsed.data,
      });
    },
  };
}
