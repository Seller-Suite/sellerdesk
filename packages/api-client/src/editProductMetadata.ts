import {
  editProductMetadataInputSchema,
  editProductMetadataResponseSchema,
  editProductMetadataScopeSchema,
  productMetadataReadinessResponseSchema,
  type ProductMetadataReadiness,
  type EditProductMetadataInput,
  type EditProductMetadataResponse,
  type EditProductMetadataScope,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
function sameActor(actor: EditProductMetadataResponse['actor'], scope: EditProductMetadataScope) {
  return (
    sameId(actor.memberId, scope.memberId) &&
    sameId(actor.userId, scope.userId) &&
    sameId(actor.workspaceId, scope.workspaceId)
  );
}

/** One CAS request. Never retry automatically, including on an abort or untrusted response. */
export async function editProductMetadata(
  client: ApiClient,
  scope: EditProductMetadataScope,
  input: EditProductMetadataInput,
  signal?: AbortSignal
): Promise<EditProductMetadataResponse> {
  const target = editProductMetadataScopeSchema.parse(scope);
  const body = editProductMetadataInputSchema.parse(input);
  if (
    !sameId(body.expectedMemberId, target.memberId) ||
    !sameId(body.expectedUserId, target.userId)
  ) {
    throw new Error('Product edit actor changed.');
  }
  const result = await client.api.workspaces[':workspaceId'].products[':productId'].metadata.$patch(
    { param: { workspaceId: target.workspaceId, productId: target.productId }, json: body },
    { init: { signal, cache: 'no-store' } }
  );
  if (!result.ok) throw await toApiError(result);
  const parsed = editProductMetadataResponseSchema.safeParse(await result.json());
  if (
    result.status !== 200 ||
    !parsed.success ||
    !sameActor(parsed.data.actor, target) ||
    parsed.data.product.id.toLowerCase() !== target.productId.toLowerCase() ||
    parsed.data.product.version !== body.expectedVersion + 1 ||
    parsed.data.product.name !== body.name ||
    parsed.data.product.description !== body.description ||
    parsed.data.product.category !== body.category
  ) {
    throw new ApiError(result.status, 'unknown_error', 'Unexpected product edit response.');
  }
  return parsed.data;
}

/** A fresh exact authorized product read; this does not establish whether a lost write committed. */
export async function getProductMetadata(
  client: ApiClient,
  scope: EditProductMetadataScope,
  signal?: AbortSignal
): Promise<EditProductMetadataResponse> {
  const target = editProductMetadataScopeSchema.parse(scope);
  const result = await client.api.workspaces[':workspaceId'].products[':productId'].metadata.$get(
    { param: { workspaceId: target.workspaceId, productId: target.productId } },
    { init: { signal, cache: 'no-store' } }
  );
  if (!result.ok) throw await toApiError(result);
  const parsed = editProductMetadataResponseSchema.safeParse(await result.json());
  if (
    result.status !== 200 ||
    !parsed.success ||
    !sameActor(parsed.data.actor, target) ||
    parsed.data.product.id.toLowerCase() !== target.productId.toLowerCase()
  ) {
    throw new ApiError(result.status, 'unknown_error', 'Unexpected product metadata response.');
  }
  return parsed.data;
}

/** Strict readiness never falls back to the legacy metadata read or create-product capability. */
export async function getProductMetadataReadiness(
  client: ApiClient,
  scope: EditProductMetadataScope,
  signal?: AbortSignal
): Promise<ProductMetadataReadiness> {
  const target = editProductMetadataScopeSchema.parse(scope);
  const result = await client.api.workspaces[':workspaceId'].products[':productId'].metadata[
    'edit-readiness'
  ].$get(
    {
      param: { workspaceId: target.workspaceId, productId: target.productId },
      query: { expectedMemberId: target.memberId, expectedUserId: target.userId },
    },
    { init: { signal, cache: 'no-store' } }
  );
  if (!result.ok) throw await toApiError(result);
  const parsed = productMetadataReadinessResponseSchema.safeParse(await result.json());
  if (
    result.status !== 200 ||
    !parsed.success ||
    !sameActor(parsed.data.actor, target) ||
    !sameId(parsed.data.product.id, target.productId)
  )
    throw new ApiError(result.status, 'unknown_error', 'Unexpected product metadata readiness.');
  return parsed.data;
}
