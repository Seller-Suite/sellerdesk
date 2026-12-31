/** The workspace list is read in one read-only repeatable-read snapshot, so the account check and the memberships share a point in time. */
export const WORKSPACE_LIST_SNAPSHOT = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;

/** Sent when the account named by the session is gone, so the client treats the session as retired. */
export const WORKSPACE_LIST_MESSAGES = {
  ACCOUNT_GONE: 'Sign in to continue.',
} as const;
