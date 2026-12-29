// Queries retry at most this many times, and only for network errors, 5xx responses and 429.
export const MAX_QUERY_RETRIES = 2;

// Position of the workspace id in a workspace-scoped query key, e.g. ['inbox', 'counts', workspaceId].
export const WORKSPACE_ID_KEY_INDEX = 2;

// Key roots whose index 2 holds the workspace id. Other roots, such as ['admin', 'users', adminId, page], are not workspace-scoped; add a root here only when its keys follow this shape.
export const WORKSPACE_SCOPED_QUERY_ROOTS: readonly unknown[] = ['inbox', 'orders'];

// How long fetched data counts as fresh before a refetch is considered.
export const QUERY_STALE_TIME_MS = 30_000;
