import {
  availableStock,
  catalogProductsPageSchema,
  catalogVariantsPageSchema,
  catalogOptionNamePageSchema,
  catalogOptionValuePageSchema,
  normalizeCatalogOption,
  type CatalogListQuery,
  type CatalogVariantsQuery,
} from '@repo/contracts';
import {
  products,
  productVariants,
  workspaces,
  catalogOptionNames,
  catalogOptionValues,
  type Database,
} from '@repo/database';
import { and, asc, eq, exists, gt, ilike, or } from 'drizzle-orm';

import { readVariantDetails } from '../productManagement/variantDetails';

import { authorizeCatalogReader } from './authorizeCatalogReader';
import { CATALOG_READ_SNAPSHOT, DEFAULT_PAGE_SIZE } from './constants';
import type { CatalogReadActor, CatalogReadTransaction } from './types';

/** Runs one catalog read in a read-only repeatable-read snapshot, after re-checking the exact session actor in that same snapshot. */
async function readAsActor<T>(
  db: Database,
  actor: CatalogReadActor,
  read: (tx: CatalogReadTransaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await authorizeCatalogReader(tx, actor);
    return read(tx);
  }, CATALOG_READ_SNAPSHOT);
}

/** Escapes SQL LIKE metacharacters so search is a literal, case-insensitive substring. */
function pattern(q: string) {
  return '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
}

/** Limits results and uses the last returned UUID as the exclusive stable page boundary. */
function page<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, cursor: rows.length > limit ? items.at(-1)!.id : null };
}

/** Lists active products of the actor's workspace, matching only active variant labels/SKUs as well as product details. */
export async function listProducts(db: Database, actor: CatalogReadActor, query: CatalogListQuery) {
  const { workspaceId } = actor;
  const limit = query.limit ?? DEFAULT_PAGE_SIZE;
  const term = query.q ? pattern(query.q) : undefined;
  return readAsActor(db, actor, async (tx) => {
    const rows = await tx
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
        category: products.category,
        version: products.version,
      })
      .from(products)
      .where(
        and(
          eq(products.workspaceId, workspaceId),
          eq(products.status, 'active'),
          query.cursor ? gt(products.id, query.cursor) : undefined,
          term
            ? or(
                ilike(products.name, term),
                ilike(products.category, term),
                ilike(products.description, term),
                exists(
                  tx
                    .select({ id: productVariants.id })
                    .from(productVariants)
                    .where(
                      and(
                        eq(productVariants.workspaceId, workspaceId),
                        eq(productVariants.productId, products.id),
                        eq(productVariants.status, 'active'),
                        or(ilike(productVariants.sku, term), ilike(productVariants.label, term))
                      )
                    )
                )
              )
            : undefined
        )
      )
      .orderBy(asc(products.id))
      .limit(limit + 1);
    return catalogProductsPageSchema.parse(page(rows, limit));
  });
}

/** Lists active sellable variants of active tenant products, with a single-snapshot stock and sale price projection. */
export async function listVariants(
  db: Database,
  actor: CatalogReadActor,
  query: CatalogVariantsQuery
) {
  const { workspaceId } = actor;
  const limit = query.limit ?? DEFAULT_PAGE_SIZE;
  const term = query.q ? pattern(query.q) : undefined;
  return readAsActor(db, actor, async (tx) => {
    const rows = await tx
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        productName: products.name,
        sku: productVariants.sku,
        label: productVariants.label,
        currency: workspaces.currency,
        salePriceMinor: productVariants.salePriceMinor,
        taxBasisPoints: productVariants.taxBasisPoints,
        onHand: productVariants.onHand,
        reserved: productVariants.reserved,
        version: productVariants.version,
      })
      .from(productVariants)
      .innerJoin(
        products,
        and(
          eq(products.id, productVariants.productId),
          eq(products.workspaceId, productVariants.workspaceId)
        )
      )
      .innerJoin(workspaces, eq(workspaces.id, productVariants.workspaceId))
      .where(
        and(
          eq(productVariants.workspaceId, workspaceId),
          eq(productVariants.status, 'active'),
          eq(products.status, 'active'),
          query.productId ? eq(productVariants.productId, query.productId) : undefined,
          query.cursor ? gt(productVariants.id, query.cursor) : undefined,
          term
            ? or(
                ilike(products.name, term),
                ilike(productVariants.label, term),
                ilike(productVariants.sku, term)
              )
            : undefined
        )
      )
      .orderBy(asc(productVariants.id))
      .limit(limit + 1);
    const result = page(rows, limit);
    const details = await readVariantDetails(
      tx,
      workspaceId,
      result.items.map((row) => row.id)
    );
    return catalogVariantsPageSchema.parse({
      cursor: result.cursor,
      items: result.items.map((row) => ({
        ...row,
        available: availableStock(row),
        ...(details.has(row.id) ? { details: details.get(row.id)! } : {}),
      })),
    });
  });
}

/** Search reusable normalized option names inside one workspace; never return another tenant's values. */
export async function listOptionNames(
  db: Database,
  actor: CatalogReadActor,
  query: CatalogListQuery
) {
  const { workspaceId } = actor;
  const limit = query.limit ?? DEFAULT_PAGE_SIZE;
  const term = query.q ? pattern(normalizeCatalogOption(query.q)) : undefined;
  return readAsActor(db, actor, async (tx) => {
    const rows = await tx
      .select({ id: catalogOptionNames.id, name: catalogOptionNames.name })
      .from(catalogOptionNames)
      .where(
        and(
          eq(catalogOptionNames.workspaceId, workspaceId),
          query.cursor ? gt(catalogOptionNames.id, query.cursor) : undefined,
          term ? ilike(catalogOptionNames.normalizedName, term) : undefined
        )
      )
      .orderBy(asc(catalogOptionNames.id))
      .limit(limit + 1);
    return catalogOptionNamePageSchema.parse(page(rows, limit));
  });
}

/** Searches reusable values scoped to the selected option name and workspace. */
export async function listOptionValues(
  db: Database,
  actor: CatalogReadActor,
  optionNameId: string,
  query: CatalogListQuery
) {
  const { workspaceId } = actor;
  const limit = query.limit ?? DEFAULT_PAGE_SIZE;
  const term = query.q ? pattern(normalizeCatalogOption(query.q)) : undefined;
  return readAsActor(db, actor, async (tx) => {
    const rows = await tx
      .select({ id: catalogOptionValues.id, value: catalogOptionValues.value })
      .from(catalogOptionValues)
      .where(
        and(
          eq(catalogOptionValues.workspaceId, workspaceId),
          eq(catalogOptionValues.optionNameId, optionNameId),
          query.cursor ? gt(catalogOptionValues.id, query.cursor) : undefined,
          term ? ilike(catalogOptionValues.normalizedValue, term) : undefined
        )
      )
      .orderBy(asc(catalogOptionValues.id))
      .limit(limit + 1);
    return catalogOptionValuePageSchema.parse(page(rows, limit));
  });
}
