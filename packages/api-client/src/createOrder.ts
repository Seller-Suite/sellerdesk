import {
  compatibleOrderStepResponseSchema,
  createManualOrderInputSchema,
  DEFAULT_FULFILMENT_METHOD,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  type CreateManualOrderInput,
  type PublicOrder,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** The caller retains its key for the same order draft until the result is confirmed. */
export type CreateOrderOptions = {
  idempotencyKey: string;
  signal?: AbortSignal;
};

/** The authoritative order snapshot; replayed means the server recognised a prior attempt. */
export type CreateOrderOutcome = {
  order: PublicOrder;
  replayed: boolean;
};

/** Creates an order without reserving stock. Never retries automatically or computes its final price locally. */
export async function createOrder(
  client: ApiClient,
  workspaceId: string,
  input: CreateManualOrderInput,
  { idempotencyKey, signal }: CreateOrderOptions
): Promise<CreateOrderOutcome> {
  const { fulfilmentMethod, ...rest } = createManualOrderInputSchema.parse(input);
  // A courier order is sent without the field, so a server that predates fulfilment methods accepts it.
  const body =
    fulfilmentMethod === undefined || fulfilmentMethod === DEFAULT_FULFILMENT_METHOD
      ? rest
      : { ...rest, fulfilmentMethod };
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error('A valid order idempotency key is required.');
  }
  const response = await client.api.workspaces[':workspaceId'].orders.$post(
    { param: { workspaceId }, json: body },
    { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { signal, cache: 'no-store' } }
  );
  if (response.status !== 200 && response.status !== 201) {
    throw await toApiError(response);
  }
  const { order } = compatibleOrderStepResponseSchema.parse(await response.json());
  return { order, replayed: response.status === 200 };
}
