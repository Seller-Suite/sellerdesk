import {
  catalogProductsPageSchema,
  catalogVariantsPageSchema,
  type CatalogListQuery,
  type CatalogVariantsQuery,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { toApiError } from './errors';

export type CatalogProductsPage = ReturnType<typeof catalogProductsPageSchema.parse>;
export type CatalogVariantsPage = ReturnType<typeof catalogVariantsPageSchema.parse>;

/** Reads active catalog products using the server's literal text search and UUID cursor. */
export async function listCatalogProducts(
  client: ApiClient,
  workspaceId: string,
  query: CatalogListQuery = {},
  { signal }: { signal?: AbortSignal } = {}
): Promise<CatalogProductsPage> {
  const response = await client.api.workspaces[':workspaceId'].products.$get(
    { param: { workspaceId }, query: { ...query, limit: query.limit?.toString() } },
    { init: { signal } }
  );
  if (!response.ok) throw await toApiError(response);
  return catalogProductsPageSchema.parse(await response.json());
}

/** Reads active variants and their server-owned stock figures, optionally within one product. */
export async function listCatalogVariants(
  client: ApiClient,
  workspaceId: string,
  query: CatalogVariantsQuery = {},
  { signal }: { signal?: AbortSignal } = {}
): Promise<CatalogVariantsPage> {
  const response = await client.api.workspaces[':workspaceId'].products.variants.$get(
    { param: { workspaceId }, query: { ...query, limit: query.limit?.toString() } },
    { init: { signal } }
  );
  if (!response.ok) throw await toApiError(response);
  return catalogVariantsPageSchema.parse(await response.json());
}
