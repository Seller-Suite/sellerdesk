import {
  isWorkspaceRole,
  permissionsForRole,
  stockHistoryItemSchema,
  stockHistorySource,
  stockMovementDeltas,
  type Permission,
  type StockHistoryAccess,
  type StockHistoryItem,
  type StockHistoryKind,
} from '@repo/contracts';

/** What one joined ledger row holds before it is shaped for a caller. */
export type StockHistoryRow = {
  id: string;
  kind: StockHistoryKind;
  quantity: number;
  reason: string | null;
  createdAt: Date;
  variantId: string;
  productId: string;
  productName: string;
  variantLabel: string | null;
  sku: string | null;
  orderId: string | null;
  orderNumber: string | null;
  actorMemberId: string | null;
  actorDisplayName: string | null;
};

/** The permissions the stored role grants that the request also claims; a stale or forged claim adds nothing. */
export function effectivePermissions(
  storedRole: string,
  claimed: readonly Permission[]
): Permission[] {
  if (!isWorkspaceRole(storedRole)) {
    return [];
  }
  return permissionsForRole(storedRole).filter((permission) => claimed.includes(permission));
}

/** Which optional fields a caller may see: the order needs orders.read, the actor members.view, the note products.write. */
export function stockHistoryAccess(permissions: readonly Permission[]): StockHistoryAccess {
  return {
    order: permissions.includes('orders.read'),
    actor: permissions.includes('members.view'),
    note: permissions.includes('products.write'),
  };
}

/** Shapes one ledger row for the caller: exact deltas, levels left null, and optional fields only when permitted. */
export function toStockHistoryItem(
  row: StockHistoryRow,
  access: StockHistoryAccess
): StockHistoryItem {
  return stockHistoryItemSchema.parse({
    id: row.id,
    kind: row.kind,
    source: stockHistorySource(row.kind),
    occurredAt: row.createdAt.toISOString(),
    variant: {
      id: row.variantId,
      productId: row.productId,
      productName: row.productName,
      variantLabel: row.variantLabel,
      sku: row.sku,
    },
    ...stockMovementDeltas(row.kind, row.quantity),
    availableBefore: null,
    availableAfter: null,
    order:
      access.order && row.orderId && row.orderNumber
        ? { id: row.orderId, orderNumber: row.orderNumber }
        : null,
    actor:
      access.actor && row.actorMemberId && row.actorDisplayName
        ? { memberId: row.actorMemberId, displayName: row.actorDisplayName }
        : null,
    note: access.note ? row.reason : null,
  });
}
