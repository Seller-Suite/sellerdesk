export { createApiClient, type ApiClient, type ApiClientOptions } from './client';
export { createAuthenticatedFetch, type ApiAuthOptions } from './authenticatedFetch';
export { ApiError, toApiError } from './errors';
export { ApiClientProvider, useApiClient, type ApiClientProviderProps } from './provider';
export {
  createIdempotencyKey,
  createIdempotentRequestKeys,
  type IdempotentRequestKeys,
} from './idempotencyKeys';
export {
  createWorkspace,
  listWorkspaces,
  type CreateWorkspaceOptions,
  type CreateWorkspaceOutcome,
} from './workspaces';

export { getOrder, listOrders, searchOrders } from './orders';
export {
  listCatalogProducts,
  listCatalogVariants,
  type CatalogProductsPage,
  type CatalogVariantsPage,
} from './catalog';
