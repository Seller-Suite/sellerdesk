export const MAX_HISTORY_MESSAGES = 20;
export const MAX_TEXT_LENGTH = 2000;
export const MAX_DRAFT_LINES = 20;
export const MAX_DRAFT_QUANTITY = 1000;

/** The longest the service waits for the provider, the history reader or the catalog resolver. */
export const AGENT_MAX_TIMEOUT_MS = 15_000;
/** The wait used when the composition root does not choose one. */
export const AGENT_DEFAULT_TIMEOUT_MS = 10_000;

/** Fixed handoff summaries, so no raw conversation, provider output or error text reaches the seller or a log. */
export const AGENT_HANDOFF_SUMMARIES = {
  provider_error: 'The assistant could not prepare a proposal. Please reply manually.',
  provider_timeout: 'The assistant took too long. Please reply manually.',
  malformed_output: 'The assistant returned an unusable proposal. Please reply manually.',
  history_unavailable: 'The conversation could not be read. Please reply manually.',
  catalog_unavailable: 'Product availability could not be checked. Please check stock manually.',
  item_unavailable: 'A requested item is not available in the requested quantity.',
} as const;
