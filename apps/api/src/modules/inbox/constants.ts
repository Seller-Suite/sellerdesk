export const PROVIDER_SKEW_MS = 300_000;
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const SAFETY_MS = 300_000;
export const CLOSING_MS = 7200_000;
export const PREVIEWS = {
  text: '',
  media: 'Document',
  location: 'Location',
  contact_card: 'Contact',
  unsupported: 'Unsupported message',
  template: 'Template',
};
export const OUTBOX_LEASE_SECONDS = 120;
export const OUTBOX_SWEEP_INTERVAL_MS = 5000;
export const OUTBOX_SWEEP_BATCH = 25;
export const ABANDONED_REPLAY_DAYS = 90;
// Delay after a local budget deferral, indexed by attempt number (capped at the last entry).
export const BUDGET_BACKOFF_SECONDS = [15, 30, 60, 120, 300];
// Default Graph request budgets per minute and the per-call timeout. Proposals pending Meta limits (G27).
export const GRAPH_WORKSPACE_LIMIT_PER_MINUTE = 500;
export const GRAPH_CHANNEL_LIMIT_PER_MINUTE = 80;
export const GRAPH_TIMEOUT_MS = 15_000;
// Optional request header a current client sets to the member it selected; a read for any other member is refused.
export const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';
