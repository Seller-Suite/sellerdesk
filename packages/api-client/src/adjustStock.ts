import {
  adjustStockInputSchema,
  adjustStockResponseSchema,
  adjustStockScopeSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  type AdjustStockInput,
  type AdjustStockResponse,
  type AdjustStockScope,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

/** The caller must retain the exact key, scope and normalized draft until the outcome is known. */
export type AdjustStockOptions = {
  idempotencyKey: string;
  signal?: AbortSignal;
};

/** A replay returns the original movement and current stock; the client never calculates balances. */
export type AdjustStockOutcome = AdjustStockResponse & { replayed: boolean };

/**
 * Records one manual stock adjustment. Never retries automatically. An abort, connection failure or
 * invalid response may occur after the server committed; only an explicit repeat with the same key,
 * scope and body can safely recover that outcome. Never generate a new key for an uncertain attempt.
 */
export async function adjustStock(
  client: ApiClient,
  scope: AdjustStockScope,
  input: AdjustStockInput,
  { idempotencyKey, signal }: AdjustStockOptions
): Promise<AdjustStockOutcome> {
  const param = adjustStockScopeSchema.parse(scope);
  const body = adjustStockInputSchema.parse(input);
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error('A valid stock adjustment idempotency key is required.');
  }
  const response = await client.api.workspaces[':workspaceId'].products.variants[':variantId'][
    'stock-adjustments'
  ].$post(
    { param, json: body },
    { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { cache: 'no-store', signal } }
  );
  if (response.status !== 200 && response.status !== 201) {
    throw await toApiError(response);
  }
  const result = adjustStockResponseSchema.parse(await response.json());
  if (
    result.adjustment.variantId.toLowerCase() !== param.variantId.toLowerCase() ||
    result.adjustment.quantity !== body.quantity ||
    result.adjustment.reason !== body.reason
  ) {
    throw new Error('The stock adjustment response did not match this request.');
  }
  return { ...result, replayed: response.status === 200 };
}
