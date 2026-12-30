import { randomUUID } from 'node:crypto';

import {
  type Database,
  orderItems,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
} from '@repo/database';
import { and, desc, eq, gte, lt, or, sql } from 'drizzle-orm';

import { inboxTenant } from './inboxFixtures';
import { orderTenant } from './orderFixtures';

/** The first synthetic ledger millisecond, so every seeded row has a fixed, reproducible time. */
export const LEDGER_BASE_TIME = '2026-01-01 00:00:00+00';

/** Where the synthetic tie run starts and how many consecutive rows share one millisecond inside it. */
export const TIE_RUN_START = 100_000;
export const TIE_RUN_LENGTH = 500;

export type SeededWorkspace = {
  workspaceId: string;
  /** The variants in the order the seed spreads rows over them: the first is the busiest, the last the rarest. */
  variantIds: string[];
};

/** Creates one synthetic workspace with the given number of active variants of one product. */
export async function seedWorkspaceWithVariants(
  db: Database,
  variantCount: number
): Promise<SeededWorkspace> {
  const tenant = await orderTenant(db, 10, await inboxTenant(db));
  const variantIds = [tenant.variantId];
  for (let index = 1; index < variantCount; index += 1) {
    const [variant] = await db
      .insert(productVariants)
      .values({
        workspaceId: tenant.workspaceId,
        productId: tenant.productId,
        sku: `KEYSET-${index}-${randomUUID().slice(0, 8)}`,
        label: `Variant ${index}`,
        salePriceMinor: 10_000,
        taxBasisPoints: 500,
        onHand: 10,
      })
      .returning({ id: productVariants.id });
    variantIds.push(variant!.id);
  }
  return { workspaceId: tenant.workspaceId, variantIds };
}

/**
 * Bulk-inserts `rowCount` stock adjustments for one workspace with set-based SQL. Row `i` is newer than
 * row `i - 1`. About 2.3 rows share each millisecond, one run of TIE_RUN_LENGTH rows shares a single
 * millisecond, and ids are md5-derived so id order is unrelated to time order. Every workspace uses the
 * same clock, so rows of different workspaces tie on time exactly. Variants take 60%, 25%, 10% and 5% of
 * rows in the order given, so the last variant is rare. Deterministic: the same arguments give the same rows.
 */
export async function seedLedgerRows(
  db: Database,
  workspace: SeededWorkspace,
  tag: string,
  rowCount: number
): Promise<void> {
  const [busy, second, third, rare] = workspace.variantIds;
  await db.execute(sql`
    insert into stock_movements (id, workspace_id, variant_id, kind, quantity, reason, created_at)
    select
      md5(${tag} || ':' || series.i)::uuid,
      ${workspace.workspaceId}::uuid,
      case
        when series.i % 20 = 0 then ${rare ?? busy}::uuid
        when series.i % 20 < 3 then ${third ?? busy}::uuid
        when series.i % 20 < 8 then ${second ?? busy}::uuid
        else ${busy}::uuid
      end,
      'adjustment',
      1 + (series.i % 5),
      'Synthetic recount',
      ${sql.raw(`timestamptz '${LEDGER_BASE_TIME}'`)} + (
        floor(
          (case
            when series.i < ${TIE_RUN_START} then series.i
            when series.i < ${TIE_RUN_START + TIE_RUN_LENGTH} then ${TIE_RUN_START}
            else series.i - ${TIE_RUN_LENGTH - 1}
          end) * 3 / 7
        )::int * interval '1 millisecond'
      )
    from generate_series(0, ${rowCount - 1}) as series(i)
  `);
}

/** The filters the stock history reader accepts that these tests exercise. */
export type KeysetFilters = {
  variantId?: string;
  fromMs?: number;
  toMs?: number;
};

export type KeysetAnchor = { id: string; createdAt: Date };

/**
 * The page query exactly as the stock history reader builds it (apps/api/src/modules/inventory/readStockHistory.ts
 * in the unmerged read-only history work, commit f8b85ce): workspace scope, optional variant and time filters,
 * the OR keyset predicate `created_at < anchor OR (created_at = anchor AND id < anchor id)`, order
 * `created_at desc, id desc`, and limit + 1. It is mirrored here only to measure indexes; no reader code changes.
 */
export function stockHistoryPageQuery(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  anchor: KeysetAnchor | null,
  limit: number
) {
  return db
    .select({
      id: stockMovements.id,
      kind: stockMovements.kind,
      quantity: stockMovements.quantity,
      reason: stockMovements.reason,
      createdAt: stockMovements.createdAt,
      variantId: productVariants.id,
      productId: products.id,
      productName: products.name,
      variantLabel: productVariants.label,
      sku: productVariants.sku,
      orderId: orders.id,
      orderNumber: orders.orderNumber,
      actorMemberId: workspaceMembers.id,
      actorDisplayName: workspaceMembers.displayName,
    })
    .from(stockMovements)
    .innerJoin(
      productVariants,
      and(
        eq(productVariants.workspaceId, stockMovements.workspaceId),
        eq(productVariants.id, stockMovements.variantId)
      )
    )
    .innerJoin(
      products,
      and(
        eq(products.workspaceId, productVariants.workspaceId),
        eq(products.id, productVariants.productId)
      )
    )
    .leftJoin(
      orderItems,
      and(
        eq(orderItems.workspaceId, stockMovements.workspaceId),
        eq(orderItems.id, stockMovements.orderItemId)
      )
    )
    .leftJoin(
      orders,
      and(eq(orders.workspaceId, orderItems.workspaceId), eq(orders.id, orderItems.orderId))
    )
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, stockMovements.workspaceId),
        eq(workspaceMembers.id, stockMovements.createdByMemberId)
      )
    )
    .where(
      and(
        eq(stockMovements.workspaceId, workspaceId),
        filters.variantId ? eq(stockMovements.variantId, filters.variantId) : undefined,
        filters.fromMs !== undefined
          ? gte(stockMovements.createdAt, new Date(filters.fromMs))
          : undefined,
        filters.toMs !== undefined
          ? lt(stockMovements.createdAt, new Date(filters.toMs))
          : undefined,
        anchor
          ? or(
              lt(stockMovements.createdAt, anchor.createdAt),
              and(eq(stockMovements.createdAt, anchor.createdAt), lt(stockMovements.id, anchor.id))
            )
          : undefined
      )
    )
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(limit + 1);
}

/** One page of the mirrored reader query: up to `limit` rows plus the anchor for the next page, or null at the end. */
export async function readStockHistoryPage(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  anchor: KeysetAnchor | null,
  limit: number
): Promise<{ ids: string[]; next: KeysetAnchor | null }> {
  const rows = await stockHistoryPageQuery(db, workspaceId, filters, anchor, limit);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    ids: page.map((row) => row.id),
    next: rows.length > limit && last ? { id: last.id, createdAt: last.createdAt } : null,
  };
}

/** Walks every page of the mirrored reader query from the newest row, and returns each page's ids in order. */
export async function walkStockHistory(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  limit: number
): Promise<string[][]> {
  const pages: string[][] = [];
  let anchor: KeysetAnchor | null = null;
  do {
    const page = await readStockHistoryPage(db, workspaceId, filters, anchor, limit);
    pages.push(page.ids);
    // A broken keyset must fail promptly, not loop until the long synthetic PG test times out.
    if (anchor && page.next) {
      const byTime = page.next.createdAt.getTime() - anchor.createdAt.getTime();
      if (byTime > 0 || (byTime === 0 && page.next.id >= anchor.id)) {
        throw new Error('Stock history cursor did not advance.');
      }
    }
    anchor = page.next;
  } while (anchor);
  return pages;
}

/**
 * The expected newest-first sequence, built without any index or keyset predicate: read the scope's rows
 * unordered and sort them in JavaScript by millisecond time then id (lowercase uuid text sorts like uuid bytes).
 */
export async function expectedLedgerOrder(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters
): Promise<{ id: string; createdAt: Date }[]> {
  const rows = await db
    .select({ id: stockMovements.id, createdAt: stockMovements.createdAt })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.workspaceId, workspaceId),
        filters.variantId ? eq(stockMovements.variantId, filters.variantId) : undefined,
        filters.fromMs !== undefined
          ? gte(stockMovements.createdAt, new Date(filters.fromMs))
          : undefined,
        filters.toMs !== undefined
          ? lt(stockMovements.createdAt, new Date(filters.toMs))
          : undefined
      )
    );
  return rows.sort((a, b) => {
    const byTime = b.createdAt.getTime() - a.createdAt.getTime();
    if (byTime !== 0) return byTime;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

export type PlanNode = {
  'Node Type': string;
  'Index Name'?: string;
  'Relation Name'?: string;
  'Index Cond'?: string;
  Filter?: string;
  'Rows Removed by Filter'?: number;
  'Actual Rows'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: PlanNode[];
};

/** The plan of the mirrored reader query as the planner chose it, with no planner settings changed. */
export async function explainStockHistoryPage(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  anchor: KeysetAnchor | null,
  limit: number
): Promise<{ root: PlanNode; text: string }> {
  const query = stockHistoryPageQuery(db, workspaceId, filters, anchor, limit);
  const json = await db.execute<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(
    sql`explain (analyze, buffers, format json) ${query}`
  );
  const text = await db.execute<{ 'QUERY PLAN': string }>(sql`explain (analyze, buffers) ${query}`);
  return {
    root: json[0]!['QUERY PLAN'][0]!.Plan,
    text: text.map((row) => row['QUERY PLAN']).join('\n'),
  };
}

/** Every node of a plan tree, parents before children. */
export function planNodes(root: PlanNode): PlanNode[] {
  return [root, ...(root.Plans ?? []).flatMap(planNodes)];
}

/** The scan nodes that read `stock_movements`, so a test can see which index served the ledger. */
export function ledgerScans(root: PlanNode): PlanNode[] {
  return planNodes(root).filter((node) => node['Relation Name'] === 'stock_movements');
}

/** The index of the first position where two id lists differ, or -1 when they are identical. */
export function firstDifferenceIndex(actual: string[], expected: string[]): number {
  const length = Math.max(actual.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    if (actual[index] !== expected[index]) return index;
  }
  return -1;
}

/**
 * The same page as `readStockHistoryPage` but with the keyset bound written as one row comparison,
 * `(created_at, id) < (anchor)`, selecting only ids. Not used by the reader: it exists to show that the new
 * indexes can bound a deep page when the predicate is written this way, and that it matches the OR form.
 */
export function rowValuePageQuery(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  anchor: KeysetAnchor,
  limit: number
) {
  return db
    .select({ id: stockMovements.id })
    .from(stockMovements)
    .where(
      and(
        eq(stockMovements.workspaceId, workspaceId),
        filters.variantId ? eq(stockMovements.variantId, filters.variantId) : undefined,
        filters.fromMs !== undefined
          ? gte(stockMovements.createdAt, new Date(filters.fromMs))
          : undefined,
        filters.toMs !== undefined
          ? lt(stockMovements.createdAt, new Date(filters.toMs))
          : undefined,
        sql`(${stockMovements.createdAt}, ${stockMovements.id}) < (${anchor.createdAt.toISOString()}::timestamptz, ${anchor.id}::uuid)`
      )
    )
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(limit + 1);
}

/** The natural plan of the row-comparison page query, with no planner settings changed. */
export async function explainRowValuePage(
  db: Database,
  workspaceId: string,
  filters: KeysetFilters,
  anchor: KeysetAnchor,
  limit: number
): Promise<{ root: PlanNode; text: string }> {
  const query = rowValuePageQuery(db, workspaceId, filters, anchor, limit);
  const json = await db.execute<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(
    sql`explain (analyze, buffers, format json) ${query}`
  );
  const text = await db.execute<{ 'QUERY PLAN': string }>(sql`explain (analyze, buffers) ${query}`);
  return {
    root: json[0]!['QUERY PLAN'][0]!.Plan,
    text: text.map((row) => row['QUERY PLAN']).join('\n'),
  };
}
