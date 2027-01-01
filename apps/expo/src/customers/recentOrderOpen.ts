import { CUSTOMER_RECENT_ORDER_PERMISSION, CUSTOMER_RECENT_ORDER_ROUTE } from './constants';
import type { CustomerRecentOrderHref, RecentOrderOpenRequest } from './types';

/** True when the workspace grants the permission the existing order detail route needs; the route checks it again. */
export function canOpenRecentOrders(permissions: readonly string[]): boolean {
  return permissions.includes(CUSTOMER_RECENT_ORDER_PERMISSION);
}

/**
 * Builds the existing order detail href for one order, or null. Every condition must hold now: a current visit and
 * render, this screen on top, the order permission, a settled profile answering for exactly the selected customer,
 * and the order being one of that profile's own recent orders. Nothing here is read from the request the user made.
 */
export function resolveRecentOrderHref(
  request: RecentOrderOpenRequest
): CustomerRecentOrderHref | null {
  const { orderId, scope, selectedId, detail, isCurrent, screenFocused } = request;
  if (!isCurrent() || !screenFocused || !canOpenRecentOrders(scope.permissions)) return null;
  if (selectedId === null || !detail.isSuccess || detail.isFetching || !detail.data) return null;
  if (detail.data.customerId !== selectedId) return null;
  if (!detail.data.orders?.recent.some((order) => order.orderId === orderId)) return null;
  return { pathname: CUSTOMER_RECENT_ORDER_ROUTE, params: { orderId } };
}
