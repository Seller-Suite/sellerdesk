import type { QueryClient } from '@tanstack/react-query';

import { ORDER_PRIVATE_CACHE_KINDS } from './constants';

/** Removes every cached order detail and payment history one user fetched in one workspace. */
export function removePrivateOrderDetailCaches(
  queryClient: QueryClient,
  workspaceId: string,
  userId: string
) {
  for (const kind of ORDER_PRIVATE_CACHE_KINDS) {
    queryClient.removeQueries({ queryKey: ['orders', kind, workspaceId, userId] });
  }
}

/** Builds the opaque key that retires a detail host whenever its session, user, workspace, role, client or order changes. */
export function buildOrderDetailHostKey(parts: {
  sessionId: string;
  sessionUserId: string;
  userId: string;
  workspaceId: string;
  permissions: readonly string[];
  clientId: number | undefined;
  orderId: string;
}) {
  return JSON.stringify([
    parts.sessionId,
    parts.sessionUserId,
    parts.userId,
    parts.workspaceId,
    [...parts.permissions].sort(),
    parts.clientId,
    parts.orderId,
  ]);
}
