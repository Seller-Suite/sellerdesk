import {
  approveOrderReturn,
  cancelOrder,
  closeOrderReturn,
  confirmOrder,
  deliverOrder,
  packOrder,
  processOrder,
  receiveOrderReturn,
  recordOrderPayment,
  recordOrderRefund,
  rejectOrderReturn,
  requestOrderReturn,
  restockOrderReturn,
  returnOrderToOrigin,
  shipOrder,
  unpackOrder,
  type ApiClient,
  type LedgerEntryBody,
  type RecordedLedgerEntry,
  type RestockLineInput,
} from '@repo/api-client';
import type { Permission, PublicOrder, RestockReturnResponse } from '@repo/contracts';

import type { LedgerEntryKind, OrderActionId } from '../types';

/**
 * The order a request is about: its workspace and id, which every endpoint path needs, plus the signed-in
 * user and the permissions they hold there, which scope every cached answer so none outlives its access.
 */
export type OrderTarget = {
  userId: string;
  workspaceId: string;
  orderId: string;
  permissions: readonly Permission[];
};

/** One order step to run, with the version the screen last showed (pack and unpack check it on the server). */
export type OrderStepRequest = {
  id: OrderActionId;
  expectedVersion: number;
};

/** Runs one order step against the matching endpoint and resolves with the order the server returns. */
export async function runOrderStep(
  client: ApiClient,
  target: OrderTarget,
  request: OrderStepRequest
): Promise<PublicOrder> {
  switch (request.id) {
    case 'confirm':
      return confirmOrder(client, target);
    case 'process':
      return processOrder(client, target);
    case 'cancel':
      return cancelOrder(client, target);
    case 'pack':
      return packOrder(client, target, request.expectedVersion);
    case 'unpack':
      return unpackOrder(client, target, request.expectedVersion);
    case 'ship':
      return shipOrder(client, target);
    case 'deliver':
      return deliverOrder(client, target);
    case 'returnToOrigin':
      return returnOrderToOrigin(client, target);
    case 'requestReturn':
      return requestOrderReturn(client, target);
    case 'approveReturn':
      return approveOrderReturn(client, target);
    case 'rejectReturn':
      return rejectOrderReturn(client, target);
    case 'receiveReturn':
      return receiveOrderReturn(client, target);
    case 'closeReturn':
      return closeOrderReturn(client, target);
  }
}

/** Restocks the inspected lines of a received return; the server answers the order and what it recorded. */
export function runRestock(
  client: ApiClient,
  target: OrderTarget,
  lines: readonly RestockLineInput[]
): Promise<RestockReturnResponse> {
  return restockOrderReturn(client, target, lines);
}

/** Records a payment or a refund with the key the form chose for this exact submission. */
export function runLedgerEntry(
  client: ApiClient,
  target: OrderTarget,
  kind: LedgerEntryKind,
  body: LedgerEntryBody,
  idempotencyKey: string
): Promise<RecordedLedgerEntry> {
  return kind === 'payment'
    ? recordOrderPayment(client, target, body, idempotencyKey)
    : recordOrderRefund(client, target, body, idempotencyKey);
}
