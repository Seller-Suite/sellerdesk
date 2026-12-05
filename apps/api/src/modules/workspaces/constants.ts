export const WORKSPACES_BASE_PATH = '/api/workspaces';

export const DEFAULT_OWNER_DISPLAY_NAME = 'Owner';

/** A hard cap on one member list response until member pagination exists. */
export const MEMBERS_LIST_LIMIT = 200;

export const WORKSPACES_MESSAGES = {
  VALIDATION_FAILED: 'Check the highlighted fields.',
  INVALID_IDEMPOTENCY_KEY: 'The Idempotency-Key header must be 1 to 128 printable characters.',
  LIMIT_REACHED: 'You have reached the number of workspaces your plan allows.',
} as const;
