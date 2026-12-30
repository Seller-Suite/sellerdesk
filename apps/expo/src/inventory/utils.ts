/** The session facts the Inventory screens need; the shape matches what the auth client's session hook returns. */
export type InventorySessionState = {
  isPending: boolean;
  isRefetching?: boolean;
  error?: unknown;
  data?: { user: { id: string }; session?: { id: string; userId?: string } | null } | null;
};

/**
 * True only for a settled, coherent session: not loading or refreshing, no error, and the session belongs to
 * the signed-in user. A refresh in flight or a mismatched session never counts as ready.
 */
export function isInventorySessionCoherent({
  isPending,
  isRefetching,
  error,
  data,
}: InventorySessionState): boolean {
  return Boolean(
    !isPending &&
    !isRefetching &&
    !error &&
    data?.user.id &&
    data.session?.id &&
    data.session.userId === data.user.id
  );
}
