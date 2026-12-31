import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  catalogOptionNames,
  catalogOptionValues,
  productVariants,
  products,
  users,
  type Database,
} from '@repo/database';
import { Hono } from 'hono';

import { createProductRoutes } from '../../src/modules/products/routes';
import type { inboxTenant } from './inboxFixtures';

export type Tenant = Awaited<ReturnType<typeof inboxTenant>>;

// Values that must never appear in any answer: cost, a foreign tenant's marker and internal columns.
export const COST_MINOR = 4321;
export const FOREIGN_MARKER = 'FOREIGN-TENANT-MARKER';

// Seeds `count` active products, each with one active variant (with a purchase price), plus one option name and value.
export async function seedCatalog(db: Database, workspaceId: string, label: string, count = 3) {
  const productIds: string[] = [];
  const variantIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const [product] = await db
      .insert(products)
      .values({ workspaceId, name: `${label} product ${index}` })
      .returning({ id: products.id });
    const [variant] = await db
      .insert(productVariants)
      .values({
        workspaceId,
        productId: product!.id,
        sku: `${label}-SKU-${index}`,
        salePriceMinor: 1000 + index,
        purchasePriceMinor: COST_MINOR,
        onHand: 10,
        reserved: 2,
      })
      .returning({ id: productVariants.id });
    productIds.push(product!.id);
    variantIds.push(variant!.id);
  }
  const [name] = await db
    .insert(catalogOptionNames)
    .values({
      workspaceId,
      name: `${label} Flavor`,
      normalizedName: `${label} flavor`.toLowerCase(),
    })
    .returning({ id: catalogOptionNames.id });
  await db.insert(catalogOptionValues).values({
    workspaceId,
    optionNameId: name!.id,
    value: `${label} Mango`,
    normalizedValue: `${label} mango`.toLowerCase(),
  });
  return { productIds, variantIds, optionNameId: name!.id };
}

export async function addUser(db: Database) {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  return user!.id;
}

export type MountOptions = {
  sessionUserId?: string | null;
  memberId?: string;
  claimedRole?: WorkspaceRole;
  /** Runs after the middleware has verified membership and before the query: the race window. */
  gap?: () => Promise<void>;
  /** The database the routes read from. */
  db: Database;
};

/** Mounts the real product routes; the membership claim is read first and `gap` then runs, so tests can change the world mid-request. */
export function mountCatalog(tenant: Tenant, options: MountOptions) {
  const {
    sessionUserId = tenant.userId,
    memberId = tenant.memberId,
    claimedRole = WorkspaceRole.AGENT,
    gap = async () => {},
    db,
  } = options;
  const app = new Hono().route(
    '/',
    createProductRoutes({
      db,
      getSessionUser: async () =>
        sessionUserId ? { id: sessionUserId, name: 'Seller', role: 'user' } : null,
      findMembership: async (workspaceId) => {
        if (workspaceId !== tenant.workspaceId) return null;
        const claim = { memberId, role: claimedRole };
        await gap();
        return claim;
      },
      createProduct: async () => {
        throw new Error('reads never create products');
      },
      adjustStock: async () => {
        throw new Error('reads never adjust stock');
      },
      createEnabled: false,
      stockAdjustEnabled: false,
    })
  );
  const base = `/api/workspaces/${tenant.workspaceId}/products`;
  return { app, base, get: (path = '') => app.request(base + path) };
}
