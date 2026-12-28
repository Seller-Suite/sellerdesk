import { roleHasPermission } from '@repo/contracts';

import type { CatalogWritePolicy } from './types';

/** Refuses every role; the safe choice for any caller that has not been given an explicit policy. */
export const denyCatalogWrites: CatalogWritePolicy = () => false;

/**
 * Interim policy until `products.write` exists in `@repo/contracts`: a role may write the catalog when
 * the role matrix already lets it override prices (today owner and admin), since a catalog write sets
 * sale prices. The matrix stays the only place a role maps to permissions; no role name is read here.
 * Before going live, replace the permission with `products.write` (see PROPOSED_PRODUCTS_WRITE_PERMISSION).
 */
export const interimCatalogWritePolicy: CatalogWritePolicy = (role) =>
  roleHasPermission(role, 'orders.priceOverride');
