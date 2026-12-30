import {
  WorkspaceStatus,
  stockHistoryResponseSchema,
  type StockHistoryResponse,
} from '@repo/contracts';
import {
  orderItems,
  orders,
  productVariants,
  products,
  stockMovements,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { and, desc, eq, gte, isNull, lt, sql, type SQL } from 'drizzle-orm';

import { ORDER_READ_TRANSACTION } from '../orders/constants';
import { STOCK_HISTORY_MESSAGES, UUID_PATTERN } from './constants';
import {
  decodeStockHistoryCursor,
  encodeStockHistoryCursor,
  normalizeStockHistoryFilters,
} from './cursor';
import { StockHistoryRequestError } from './errors';
import type { Tx } from '../productManagement/types';
import type { StockHistoryAnchor, StockHistoryFilters, StockHistoryRequest } from './types';
import {
  effectivePermissions,
  stockHistoryAccess,
  toStockHistoryItem,
  type StockHistoryRow,
} from './utils';

/** The ledger rows these filters select inside one workspace; the anchor check and the page share it. */
function filterConditions(workspaceId: string, filters: StockHistoryFilters): (SQL | undefined)[] {
  return [
    eq(stockMovements.workspaceId, workspaceId),
    filters.productId ? eq(productVariants.productId, filters.productId) : undefined,
    filters.variantId ? eq(stockMovements.variantId, filters.variantId) : undefined,
    filters.fromMs !== null ? gte(stockMovements.createdAt, new Date(filters.fromMs)) : undefined,
    filters.toMs !== null ? lt(stockMovements.createdAt, new Date(filters.toMs)) : undefined,
  ];
}

/** Finds the token's anchor row inside the same workspace and filter selection, matching id and millisecond time. */
async function verifyAnchor(
  tx: Tx,
  workspaceId: string,
  filters: StockHistoryFilters,
  tokenAnchor: StockHistoryAnchor
): Promise<{ id: string; createdAt: Date } | null> {
  const [row] = await tx
    .select({ id: stockMovements.id, createdAt: stockMovements.createdAt })
    .from(stockMovements)
    .innerJoin(
      productVariants,
      and(
        eq(productVariants.workspaceId, stockMovements.workspaceId),
        eq(productVariants.id, stockMovements.variantId)
      )
    )
    .where(and(...filterConditions(workspaceId, filters), eq(stockMovements.id, tokenAnchor.id)));
  return row && row.createdAt.getTime() === tokenAnchor.createdAtMs ? row : null;
}

/** Lexicographic bound on the verified non-null timestamp/UUID anchor, matching both DESC index keys. */
export function stockHistoryPageBound(anchor: { id: string; createdAt: Date }): SQL {
  return sql`(${stockMovements.createdAt}, ${stockMovements.id}) < (${anchor.createdAt.toISOString()}::timestamptz, ${anchor.id}::uuid)`;
}

/** The token for the page after the given last row, or null when this page is the last. */
function nextCursorFor(
  workspaceId: string,
  filters: StockHistoryFilters,
  lastRow: { id: string; createdAt: Date } | undefined
): string | null {
  return lastRow
    ? encodeStockHistoryCursor(workspaceId, filters, {
        createdAtMs: lastRow.createdAt.getTime(),
        id: lastRow.id,
      })
    : null;
}

/**
 * Reads a bounded page of one workspace's stock ledger, newest first, in a consistent read-only snapshot.
 * The exact user, member and workspace are re-checked in the database; the page never leaves the
 * workspace, and optional order, actor and note fields appear only when that role may see them. Read-only.
 */
export async function readStockHistory(
  db: Database,
  { workspaceId, memberId, userId, permissions, query }: StockHistoryRequest
): Promise<StockHistoryResponse> {
  if (
    !permissions.includes('products.read') ||
    !UUID_PATTERN.test(workspaceId) ||
    !UUID_PATTERN.test(memberId) ||
    !UUID_PATTERN.test(userId)
  ) {
    throw new StockHistoryRequestError('forbidden');
  }
  return db.transaction(async (tx) => {
    const [member] = await tx
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(
          eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.id, memberId),
          eq(workspaceMembers.userId, userId),
          isNull(workspaceMembers.removedAt),
          eq(workspaces.status, WorkspaceStatus.ACTIVE)
        )
      );
    const granted = member ? effectivePermissions(member.role, permissions) : [];
    if (!granted.includes('products.read')) {
      throw new StockHistoryRequestError('forbidden');
    }
    const access = stockHistoryAccess(granted);

    // A token is accepted only when its unkeyed checksum matches this workspace and filters, and its
    // anchor row still exists inside that same selection with the same millisecond time. Every failure
    // gives the same answer, so a caller learns nothing about rows outside what they may page through.
    const filters = normalizeStockHistoryFilters(query);
    const tokenAnchor = query.cursor
      ? decodeStockHistoryCursor(query.cursor, workspaceId, filters)
      : null;
    const anchor = tokenAnchor ? await verifyAnchor(tx, workspaceId, filters, tokenAnchor) : null;
    if (query.cursor && !anchor) {
      throw new StockHistoryRequestError('validation_failed', {
        cursor: STOCK_HISTORY_MESSAGES.INVALID_CURSOR,
      });
    }

    const rows: StockHistoryRow[] = await tx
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
          ...filterConditions(workspaceId, filters),
          anchor ? stockHistoryPageBound(anchor) : undefined
        )
      )
      .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
      .limit(query.limit + 1);

    const page = rows.slice(0, query.limit);
    return stockHistoryResponseSchema.parse({
      items: page.map((row) => toStockHistoryItem(row, access)),
      nextCursor: nextCursorFor(
        workspaceId,
        filters,
        rows.length > query.limit ? page.at(-1) : undefined
      ),
      access,
    });
  }, ORDER_READ_TRANSACTION);
}
