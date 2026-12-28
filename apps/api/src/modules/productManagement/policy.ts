import { roleHasPermission } from '@repo/contracts';

import type { CatalogWritePolicy } from './types';

/** Refuses every role; the safe choice for any caller that has not been given an explicit policy. */
export const denyCatalogWrites: CatalogWritePolicy = () => false;

/**
 * Lets a role write the catalog only when the role matrix in `@repo/contracts` grants it `products.write`
 * (owner and admin). The matrix stays the only place a role maps to permissions; no role name is read here.
 */
export const catalogWritePolicy: CatalogWritePolicy = (role) =>
  roleHasPermission(role, 'products.write');
