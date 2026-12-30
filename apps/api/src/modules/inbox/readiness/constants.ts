/** Path segment of the read-only setup readiness route, under /api/workspaces/:workspaceId/inbox. */
export const READINESS_ROUTE_SEGMENT = '/setup';

/** The permission that may read readiness and dead-receipt diagnostics; the same bar as managing channels. */
export const READINESS_PERMISSION = 'channels.manage' as const;

/** The shape of a stored id; anything else is refused before it reaches a query. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Unfinished receipts older than this many seconds make the backlog check ask for attention. */
export const RECEIPT_BACKLOG_ATTENTION_SECONDS = 300;

/** Receipt states that are not finished: still waiting, running, or backing off before a retry. */
export const UNFINISHED_RECEIPT_STATES = ['pending', 'processing', 'failed'] as const;

/** Receipt states whose failure reason is reported. */
export const FAILED_RECEIPT_STATES = ['failed', 'dead'] as const;
