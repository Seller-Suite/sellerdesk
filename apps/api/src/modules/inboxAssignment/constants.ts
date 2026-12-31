/** Postgres error codes that mean a lock or serialization race was lost and the same request may be retried. */
export const RETRYABLE_LOCK_ERROR_CODES: ReadonlySet<string> = new Set(['40P01', '40001', '55P03']);

export const ASSIGNMENT_MESSAGES = {
  VALIDATION_FAILED: 'Check the request.',
  CONVERSATION_NOT_FOUND: 'Conversation not found.',
  ACTOR_UNAVAILABLE: 'Your access to this workspace has changed.',
  ASSIGNEE_UNAVAILABLE: 'Choose an active team member of this workspace.',
  CONFLICT: 'This conversation was reassigned. Review the current assignee and try again.',
} as const;
