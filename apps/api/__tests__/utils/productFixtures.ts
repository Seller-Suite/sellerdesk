import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import {
  auditEvents,
  productCreateRequests,
  productVariants,
  products,
  stockMovements,
  orders,
  users,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { count } from 'drizzle-orm';

import { insertBillingAccount } from './billingFixtures';

export type CatalogActor = { workspaceId: string; memberId: string; userId: string };

/** A synthetic workspace with one active member holding the given role, as the actor the service receives. */
export async function catalogTenant(
  db: Database,
  role: WorkspaceRole = WorkspaceRole.ADMIN
): Promise<CatalogActor> {
  const billingAccountId = await insertBillingAccount(db);
  const [workspace] = await db
    .insert(workspaces)
    .values({ billingAccountId, name: 'Catalog Fixture' })
    .returning();
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Seller', username: 'seller_' + token })
    .returning();
  const [member] = await db
    .insert(workspaceMembers)
    .values({
      workspaceId: workspace!.id,
      displayName: 'Seller',
      role,
      userId: user!.id,
      joinedAt: new Date(0),
    })
    .returning();
  return { workspaceId: workspace!.id, memberId: member!.id, userId: user!.id };
}

/** Adds another active member with the given role to an existing synthetic workspace. */
export async function addCatalogMember(
  db: Database,
  workspaceId: string,
  role: WorkspaceRole
): Promise<CatalogActor> {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Member', username: 'member_' + token })
    .returning();
  const [member] = await db
    .insert(workspaceMembers)
    .values({ workspaceId, displayName: 'Member', role, userId: user!.id, joinedAt: new Date(0) })
    .returning();
  return { workspaceId, memberId: member!.id, userId: user!.id };
}

/** Row counts of every table this slice must leave untouched or fill exactly. */
export async function catalogCounts(db: Database) {
  const [productRows] = await db.select({ total: count() }).from(products);
  const [variantRows] = await db.select({ total: count() }).from(productVariants);
  const [stockRows] = await db.select({ total: count() }).from(stockMovements);
  const [orderRows] = await db.select({ total: count() }).from(orders);
  const [auditRows] = await db.select({ total: count() }).from(auditEvents);
  return {
    products: productRows!.total,
    variants: variantRows!.total,
    stockMovements: stockRows!.total,
    orders: orderRows!.total,
    auditEvents: auditRows!.total,
  };
}

/** Counts the durable idempotency records, which the catalog counts leave out so existing expectations stay exact. */
export async function createRequestCount(db: Database): Promise<number> {
  const [rows] = await db.select({ total: count() }).from(productCreateRequests);
  return rows!.total;
}

/** A valid request body: one product with two priced variants, with overrides. */
export function productBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Cotton kurta',
    description: 'Hand-block printed',
    category: 'Apparel',
    variants: [
      {
        label: 'M / Blue',
        sku: 'KUR-M-BLU-' + randomUUID().slice(0, 8),
        salePriceMinor: 129900,
        purchasePriceMinor: 70000,
        taxBasisPoints: 500,
      },
      {
        label: 'L / Blue',
        sku: 'KUR-L-BLU-' + randomUUID().slice(0, 8),
        salePriceMinor: 139900,
        taxBasisPoints: 500,
      },
    ],
    ...overrides,
  };
}
