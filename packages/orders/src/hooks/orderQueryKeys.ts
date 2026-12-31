import type { QueryClient } from '@tanstack/react-query';

import type { OrderTarget } from '../api/orderRequests';
import { buildPermissionsKey } from '../utils';

import { ORDER_DETAIL_KEY_INDEX } from './constants';

/**
 * Query key of one order's detail. The workspace id sits at index 2, where the app's workspace cache rules
 * look for it; the user and the permissions held there follow, so an answer fetched under one user, one
 * workspace or one role is never read under another.
 */
export function orderDetailQueryKey({ workspaceId, userId, permissions, orderId }: OrderTarget) {
  return [
    'orders',
    'detail',
    workspaceId,
    userId,
    buildPermissionsKey(permissions),
    orderId,
  ] as const;
}

/** A separate, nonpersistent payment history cache, with the same access scope. */
export function paymentHistoryQueryKey(target: OrderTarget) {
  const [, , ...scope] = orderDetailQueryKey(target);
  return ['orders', 'payment-history', ...scope] as const;
}

/** A separate, nonpersistent return and restock position cache, with the same access scope. */
export function returnPositionQueryKey(target: OrderTarget) {
  const [, , ...scope] = orderDetailQueryKey(target);
  return ['orders', 'return-position', ...scope] as const;
}

/** The second key segments of the order caches that are scoped to one user, workspace, role and order. */
const ORDER_SCOPED_SEGMENTS: readonly unknown[] = ['detail', 'payment-history', 'return-position'];

/** Removes every cached order detail or history fetched under another user, workspace or permission set than the target's. */
export async function removeOrderDetailsOutsideScope(
  queryClient: QueryClient,
  target: OrderTarget
) {
  const current = orderDetailQueryKey(target);
  const isOutsideScope = (queryKey: readonly unknown[]) =>
    queryKey[0] === 'orders' &&
    ORDER_SCOPED_SEGMENTS.includes(queryKey[1]) &&
    ORDER_DETAIL_KEY_INDEX.scope.some((index) => queryKey[index] !== current[index]);

  await queryClient.cancelQueries({ predicate: (query) => isOutsideScope(query.queryKey) });
  queryClient.removeQueries({ predicate: (query) => isOutsideScope(query.queryKey) });
}

/**
 * Drops what a refused read says the user may no longer see: a lost session (401) clears every cached order,
 * a lost workspace permission (403) clears the workspace's orders, and a missing order (404) clears that order.
 */
export async function removeCachesAfterAccessLoss(
  queryClient: QueryClient,
  target: OrderTarget,
  status: number
) {
  const isAffected = (queryKey: readonly unknown[]) => {
    if (queryKey[0] !== 'orders') return false;
    if (status === 401) return true;
    if (queryKey[ORDER_DETAIL_KEY_INDEX.workspace] !== target.workspaceId) return false;
    if (status === 403) return true;
    return (
      ORDER_SCOPED_SEGMENTS.includes(queryKey[1]) &&
      queryKey[queryKey.length - 1] === target.orderId
    );
  };

  await queryClient.cancelQueries({ predicate: (query) => isAffected(query.queryKey) });
  queryClient.removeQueries({ predicate: (query) => isAffected(query.queryKey) });
}
