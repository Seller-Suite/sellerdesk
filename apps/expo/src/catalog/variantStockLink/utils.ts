import type { Permission } from '@repo/contracts';

import type { Variant } from '../catalogRows';
import { VARIANT_STOCK_LINK_LABELS, VARIANT_STOCK_LINK_PERMISSION } from './constants';
import type {
  CatalogSessionState,
  VariantStockGate,
  VariantStockGateInput,
  VariantStockTarget,
} from './types';

/**
 * True only for a settled, coherent session and a ready workspace selection: not loading or refreshing, no
 * error, and a session that belongs to the signed-in user. The catalog parent uses it before any private read.
 */
export function isCatalogReadSettled(
  session: CatalogSessionState,
  isSelectionReady: boolean
): boolean {
  const { data, isPending, isRefetching, error } = session;
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  return Boolean(
    isSelectionReady &&
    !isPending &&
    !isRefetching &&
    !error &&
    typeof userId === 'string' &&
    userId.trim() &&
    typeof sessionId === 'string' &&
    sessionId.trim() &&
    data?.session?.userId === userId
  );
}

/** Matches the existing CatalogScreen scope exactly; stale product selections cannot join another session. */
export function catalogReadScope(
  sessionId: string,
  userId: string,
  workspaceId: string,
  permissions: readonly Permission[],
  clientId: number
): string {
  return JSON.stringify([sessionId, userId, workspaceId, [...permissions].sort(), clientId]);
}

/**
 * Decides whether a stock-history read may start now: a settled coherent session, a ready selection of the
 * catalog's own workspace, and products.read. Returns null otherwise, so no link and no read exists.
 */
export function resolveVariantStockGate({
  enabled,
  session,
  selectedWorkspace,
  isSelectionReady,
  workspaceId,
  catalogScope,
  client,
  clientId,
  authorization,
  connection,
}: VariantStockGateInput): VariantStockGate | null {
  if (
    !enabled ||
    !isCatalogReadSettled(session, isSelectionReady) ||
    !connection?.ready ||
    !connection.isCurrent() ||
    !authorization?.isCurrent()
  )
    return null;
  const user = session.data?.user?.id;
  const sessionId = session.data?.session?.id;
  if (!user || !sessionId || clientId === undefined || selectedWorkspace?.id !== workspaceId)
    return null;
  const permissions = [...selectedWorkspace.permissions].sort();
  if (
    catalogScope !== catalogReadScope(sessionId, user, workspaceId, permissions, clientId) ||
    !permissions.includes(VARIANT_STOCK_LINK_PERMISSION) ||
    authorization.client !== client ||
    authorization.userId !== user ||
    authorization.sessionId !== sessionId ||
    authorization.workspaceId !== workspaceId ||
    typeof authorization.memberId !== 'string' ||
    !authorization.memberId.trim() ||
    JSON.stringify([...authorization.permissions].sort()) !== JSON.stringify(permissions)
  )
    return null;
  return {
    scopeKey: JSON.stringify([
      'variant-stock-link',
      catalogScope,
      clientId,
      user,
      sessionId,
      workspaceId,
      authorization.memberId,
      permissions,
      authorization.opening ?? null,
      connection.generation ?? null,
    ]),
    workspaceId,
    permissions: selectedWorkspace.permissions,
  };
}

/** Keeps only the fields the history view uses, taken from the loaded server row. */
export function toVariantStockTarget(variant: Variant): VariantStockTarget {
  return {
    id: variant.id,
    productId: variant.productId,
    productName: variant.productName,
    label: variant.label,
  };
}

/** The accessible name for the link: it names the exact variant, not just the action. */
export function describeVariantStockTarget(target: VariantStockTarget): string {
  return `${target.productName}, ${target.label || VARIANT_STOCK_LINK_LABELS.defaultVariant}`;
}

/** True only while the same row object is still in the current loaded page; a replaced row is stale. */
export function isLoadedVariant(loaded: ReadonlyMap<string, Variant>, variant: Variant): boolean {
  return loaded.get(variant.id) === variant;
}
