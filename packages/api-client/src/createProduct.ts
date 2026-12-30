import {
  API_ERROR_CODES,
  createProductInputSchema,
  createProductResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  labelForVariant,
  normalizeCatalogOption,
  orderCurrencySchema,
  salePriceForVariant,
  stableStringify,
  workspaceListItemSchema,
  type CatalogOptionInput,
  type CreateProductInput as NormalizedCreateProductInput,
} from '@repo/contracts';
import type { InferRequestType, InferResponseType } from 'hono/client';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

type CreateProductRoute = ApiClient['api']['workspaces'][':workspaceId']['products']['$post'];

/** The strict body the route accepts: the seller's product and variants, never stock, status or computed price. */
export type CreateProductInput = InferRequestType<CreateProductRoute>['json'];

/** The product exactly as the API returns it after a create; the new variants start with the stock the server records. */
export type CreatedProduct = Extract<
  InferResponseType<CreateProductRoute>,
  { product: unknown }
>['product'];

/** The caller retains its key for the same product draft until the result is confirmed. */
export type CreateProductOptions = {
  idempotencyKey: string;
  signal?: AbortSignal;
};

/** The authoritative product; replayed means the key had already created it and nothing new was written. */
export type CreateProductOutcome = {
  product: CreatedProduct;
  replayed: boolean;
};

const CREATED_STATUS = 201;
const REPLAYED_STATUS = 200;
const CONFLICT_STATUS = 409;
const PRODUCT_INPUT_MESSAGE = 'Check the product details.';
const WORKSPACE_INPUT_MESSAGE = 'A valid product workspace id is required.';
const IDEMPOTENCY_KEY_MESSAGE = 'A valid product idempotency key is required.';
const UNEXPECTED_RESPONSE_MESSAGE = 'Unexpected product response.';

/** True when the error is the API's refusal of a SKU another variant in this workspace already uses. */
export function isSkuConflictError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === CONFLICT_STATUS &&
    error.code === API_ERROR_CODES.SKU_CONFLICT
  );
}

/** True when the error is the API's refusal because this key already created a different product. */
export function isIdempotencyConflictError(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === CONFLICT_STATUS &&
    error.code === API_ERROR_CODES.IDEMPOTENCY_CONFLICT
  );
}

/** Canonical option pairs are unordered in the response: the service sorts persisted option IDs, not input labels. */
function optionKeys(options: readonly CatalogOptionInput[]): string[] {
  return options
    .map((option) =>
      JSON.stringify([normalizeCatalogOption(option.name), normalizeCatalogOption(option.value)])
    )
    .sort();
}

/**
 * A 201 is the original snapshot built inside the create transaction from inserted rows in request order.
 * Verify the returned data against the normalized request using the same rules as the service, not for
 * computing or displaying a client-side price. A 200 replay can return later stock/product changes.
 */
function matchesFreshCreate(product: CreatedProduct, input: NormalizedCreateProductInput): boolean {
  if (
    product.name !== input.name ||
    product.description !== (input.description ?? null) ||
    product.category !== (input.category ?? null) ||
    product.status !== 'active' ||
    product.version !== 1 ||
    !orderCurrencySchema.safeParse(product.currency).success ||
    product.variants.length !== input.variants.length
  )
    return false;

  return product.variants.every((variant, index) => {
    const expected = input.variants[index]!;
    const effectivePrice = salePriceForVariant(expected);
    if (
      variant.sku !== (expected.sku ?? null) ||
      variant.label !== (labelForVariant(expected) ?? null) ||
      variant.salePriceMinor !== effectivePrice ||
      variant.taxBasisPoints !== expected.taxBasisPoints ||
      variant.status !== 'active' ||
      variant.version !== 1 ||
      variant.stock.onHand !== 0 ||
      variant.stock.reserved !== 0 ||
      variant.stock.available !== 0
    )
      return false;

    // Legacy simple variants have no details; structured or regular-price variants do.
    const hasDetails = expected.regularPriceMinor !== undefined || expected.options !== undefined;
    if (!hasDetails) return variant.details === undefined;
    if (!variant.details) return false;
    return (
      variant.details.regularPriceMinor === (expected.regularPriceMinor ?? effectivePrice) &&
      stableStringify(variant.details.discount) === stableStringify(expected.discount ?? null) &&
      stableStringify(optionKeys(variant.details.options)) ===
        stableStringify(optionKeys(expected.options ?? []))
    );
  });
}

/**
 * Creates a catalog product with its variants in one idempotent request. It never retries on its own,
 * never sends or computes stock or the effective price, and reads a response only if it has the exact public shape.
 */
export async function createProduct(
  client: ApiClient,
  workspaceId: string,
  input: CreateProductInput,
  { idempotencyKey, signal }: CreateProductOptions
): Promise<CreateProductOutcome> {
  // Validate against the same schema as the server, but preserve the caller's input and key exactly.
  if (!workspaceListItemSchema.shape.id.safeParse(workspaceId).success) {
    throw new Error(WORKSPACE_INPUT_MESSAGE);
  }
  const original = createProductInputSchema.safeParse(input);
  if (!original.success) throw new Error(PRODUCT_INPUT_MESSAGE);
  // Validate the actual wire shape too, retaining omission/default behavior rather than sending normalized fields.
  let wireInput: CreateProductInput;
  try {
    wireInput = JSON.parse(JSON.stringify(input));
  } catch {
    throw new Error(PRODUCT_INPUT_MESSAGE);
  }
  const normalized = createProductInputSchema.safeParse(wireInput);
  if (!normalized.success || stableStringify(normalized.data) !== stableStringify(original.data)) {
    throw new Error(PRODUCT_INPUT_MESSAGE);
  }
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    throw new Error(IDEMPOTENCY_KEY_MESSAGE);
  }
  const response = await client.api.workspaces[':workspaceId'].products.$post(
    { param: { workspaceId }, json: wireInput },
    { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey }, init: { signal, cache: 'no-store' } }
  );
  if (!response.ok) {
    throw await toApiError(response);
  }
  const product =
    response.status === CREATED_STATUS || response.status === REPLAYED_STATUS
      ? createProductResponseSchema.safeParse(
          await response.json().catch((error: unknown) => {
            // Aborting while the response body is being read is still a transport cancellation.
            if (error instanceof Error && error.name === 'AbortError') throw error;
            // Some native AbortSignal implementations lack throwIfAborted/reason.
            if (signal?.aborted) {
              const aborted = new Error('Request aborted.');
              aborted.name = 'AbortError';
              throw aborted;
            }
            return null;
          })
        )
      : undefined;
  if (
    !product?.success ||
    (response.status === CREATED_STATUS &&
      !matchesFreshCreate(product.data.product, normalized.data))
  ) {
    throw new ApiError(response.status, 'unknown_error', UNEXPECTED_RESPONSE_MESSAGE);
  }
  return { product: product.data.product, replayed: response.status === REPLAYED_STATUS };
}
