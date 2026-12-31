import type { ReadinessSessionState } from './types';

/**
 * True only for a settled, coherent session: not loading or refreshing, no error, and a session that
 * belongs to the signed-in user. A refresh in flight or a mismatched session never counts as ready.
 */
export function isReadinessSessionCoherent({
  isPending,
  isRefetching,
  error,
  data,
}: ReadinessSessionState): boolean {
  return Boolean(
    !isPending &&
    !isRefetching &&
    !error &&
    data?.user.id &&
    data.session?.id &&
    data.session.userId === data.user.id
  );
}
