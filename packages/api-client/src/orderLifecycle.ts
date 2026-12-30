import {
  IDEMPOTENCY_KEY_HEADER,
  compatibleOrderStepResponseSchema,
  compatibleRestockReturnResponseSchema,
  recordLedgerEntryResponseSchema,
  type OrderLedgerSummary,
  type PublicLedgerEntry,
  type PublicOrder,
  type RecordLedgerEntryInput,
  type RestockReturnResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';
import type { OrderRequestOptions, OrderScope } from './orderDetail';

/** One inspected line of a restock: the order line and the units that go back on the shelf. */
export type RestockLineInput = {
  orderItemId: string;
  quantity: number;
};

/** A manual payment or refund as the form sends it; the kind comes from the endpoint, not the body. */
export type LedgerEntryBody = Omit<RecordLedgerEntryInput, 'kind'>;

/** The outcome of a recorded payment or refund: the entry (the original one on a replay) and the order's position. */
export type RecordedLedgerEntry = {
  entry: PublicLedgerEntry;
  ledger: OrderLedgerSummary;
  replayed: boolean;
};

/** The part of a typed client response these helpers read: the status, the ok flag and the JSON body. */
type StepResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

/** Reads the order from a successful step response, and throws the API error for anything else. */
async function readOrderStep(response: StepResponse): Promise<PublicOrder> {
  if (!response.ok) {
    throw await toApiError(response);
  }
  return compatibleOrderStepResponseSchema.parse(await response.json()).order;
}

/** Confirms a new order, reserving its stock; the server answers the order after the step. */
export async function confirmOrder(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].confirm.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Cancels an order that has not been packed, releasing its reserved stock. */
export async function cancelOrder(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].cancel.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Moves a confirmed order into processing. */
export async function processOrder(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].process.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Marks a processing order packed; the caller sends the version it last saw, so a stale screen cannot change a later order. */
export async function packOrder(
  client: ApiClient,
  scope: OrderScope,
  expectedVersion: number,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].pack.$post(
      { param: scope, json: { expectedVersion } },
      { init: { signal } }
    )
  );
}

/** Takes a packed order back to unpacked, with the same version precondition as packing. */
export async function unpackOrder(
  client: ApiClient,
  scope: OrderScope,
  expectedVersion: number,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].unpack.$post(
      { param: scope, json: { expectedVersion } },
      { init: { signal } }
    )
  );
}

/** Ships a packed, processing order, deducting its stock; the server records no carrier or tracking detail. */
export async function shipOrder(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].ship.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Marks a shipped parcel delivered. */
export async function deliverOrder(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].deliver.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Records that a shipped parcel came back to origin (RTO); the order status stays as it is. */
export async function returnOrderToOrigin(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId']['return-to-origin'].$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Records a customer's return request on a delivered or returned-to-origin order. */
export async function requestOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].return.request.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Approves a requested return; nothing is received, restocked or refunded by this step. */
export async function approveOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].return.approve.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Rejects a requested return. */
export async function rejectOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].return.reject.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Marks an approved return as received; the goods are not yet restocked. */
export async function receiveOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].return.receive.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Closes a received return without restocking or refunding it. */
export async function closeOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  { signal }: OrderRequestOptions = {}
): Promise<PublicOrder> {
  return readOrderStep(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].return.close.$post(
      { param: scope },
      { init: { signal } }
    )
  );
}

/** Puts inspected goods of a received return back into stock, once per line; the response lists what was recorded. */
export async function restockOrderReturn(
  client: ApiClient,
  scope: OrderScope,
  lines: readonly RestockLineInput[],
  { signal }: OrderRequestOptions = {}
): Promise<RestockReturnResponse> {
  const response = await client.api.workspaces[':workspaceId'].orders[
    ':orderId'
  ].return.restock.$post(
    {
      param: scope,
      json: { lines: lines.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })) },
    },
    { init: { signal } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  return compatibleRestockReturnResponseSchema.parse(await response.json());
}

/** Reads a payment or refund response: 201 is a new entry, 200 a replay of the first attempt; any other status throws the API error. */
async function readLedgerEntryResponse(response: StepResponse): Promise<RecordedLedgerEntry> {
  if (response.status !== 200 && response.status !== 201) {
    throw await toApiError(response);
  }
  const body = recordLedgerEntryResponseSchema.parse(await response.json());
  return { ...body, replayed: response.status === 200 };
}

/** Records a manual payment on an order; the server answers 201 when recorded and 200 when the key replays the first attempt. */
export async function recordOrderPayment(
  client: ApiClient,
  scope: OrderScope,
  body: LedgerEntryBody,
  idempotencyKey: string,
  { signal }: OrderRequestOptions = {}
): Promise<RecordedLedgerEntry> {
  return readLedgerEntryResponse(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].payments.$post(
      { param: scope, json: body },
      { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { signal } }
    )
  );
}

/** Records a manual refund of money already received; the same idempotency rules as a payment apply. */
export async function recordOrderRefund(
  client: ApiClient,
  scope: OrderScope,
  body: LedgerEntryBody,
  idempotencyKey: string,
  { signal }: OrderRequestOptions = {}
): Promise<RecordedLedgerEntry> {
  return readLedgerEntryResponse(
    await client.api.workspaces[':workspaceId'].orders[':orderId'].refunds.$post(
      { param: scope, json: body },
      { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { signal } }
    )
  );
}
