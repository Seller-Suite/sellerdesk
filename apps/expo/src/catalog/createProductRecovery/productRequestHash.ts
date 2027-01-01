import {
  createProductInputSchema,
  labelForVariant,
  salePriceForVariant,
  sortedOptionInputs,
  type CreateProductInput,
} from '@repo/contracts';

import { PRODUCT_CATALOG_HASH_MARKER, PRODUCT_CREATE_HASH_OPERATION } from './constants';

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');

/**
 * Builds the exact canonical preimage the server hashes for a product create: the fixed operation tag,
 * lower-cased workspace and member ids, and the schema-normalized body. Bodies without options or a regular
 * price carry no catalog suffix, so historical hashes stay identical.
 */
export function productCreatePreimage(
  workspaceId: string,
  memberId: string,
  input: CreateProductInput
): string {
  return JSON.stringify([
    PRODUCT_CREATE_HASH_OPERATION,
    workspaceId.toLowerCase(),
    memberId.toLowerCase(),
    input.name,
    input.description ?? null,
    input.category ?? null,
    input.variants.map((variant) => [
      labelForVariant(variant) ?? null,
      variant.sku ?? null,
      salePriceForVariant(variant),
      variant.purchasePriceMinor ?? null,
      variant.taxBasisPoints,
      ...(variant.regularPriceMinor !== undefined || variant.options !== undefined
        ? [
            PRODUCT_CATALOG_HASH_MARKER,
            variant.regularPriceMinor ?? null,
            variant.discount
              ? variant.discount.kind === 'flat'
                ? ['flat', variant.discount.amountMinor]
                : ['percent', variant.discount.basisPoints]
              : null,
            sortedOptionInputs(variant).map((option) => [option.name, option.value]),
          ]
        : []),
    ]),
  ]);
}

/**
 * Computes the product request SHA-256 the server recomputes before admitting a registered write.
 * A body the contract schema does not accept, or a runtime without SHA-256, throws instead of guessing.
 */
export async function hashProductCreateRequest(
  workspaceId: string,
  memberId: string,
  body: unknown,
  subtle: Pick<SubtleCrypto, 'digest'> | undefined = globalThis.crypto?.subtle
): Promise<string> {
  const parsed = createProductInputSchema.parse(body);
  if (!subtle) throw new Error('Secure SHA-256 is unavailable.');
  const digest = await subtle.digest(
    'SHA-256',
    new TextEncoder().encode(productCreatePreimage(workspaceId, memberId, parsed))
  );
  return toHex(new Uint8Array(digest));
}
