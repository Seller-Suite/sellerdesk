import type {
  INBOX_FILTER_UNSUPPORTED,
  INBOX_ROSTER_PROBLEM,
  INBOX_SELECTION_PROBLEM,
} from './constants';

export type InboxRosterProblem = (typeof INBOX_ROSTER_PROBLEM)[keyof typeof INBOX_ROSTER_PROBLEM];
export type InboxSelectionProblem =
  (typeof INBOX_SELECTION_PROBLEM)[keyof typeof INBOX_SELECTION_PROBLEM];
export type InboxFilterUnsupportedReason =
  (typeof INBOX_FILTER_UNSUPPORTED)[keyof typeof INBOX_FILTER_UNSUPPORTED];

/** The request keys the strict list (GET) and search (POST) schemas accept; a filter needs both. */
export type InboxFilterContract = {
  listKeys: readonly string[];
  searchKeys: readonly string[];
};

/** One choice a roster offers. */
export type InboxRosterEntry = { id: string; label: string };

/**
 * A complete roster as one authorized, workspace-scoped read returned it. It must come from such a read and never from
 * conversation rows; `cursor` is the read's own continuation, which must be null for a complete roster.
 */
export type InboxRosterRead = {
  workspaceId: string;
  scopeKey: string;
  items: readonly InboxRosterEntry[];
  cursor: string | null;
};

export type InboxRosterCheck =
  { ok: true; entries: readonly InboxRosterEntry[] } | { ok: false; problem: InboxRosterProblem };

/** Whether one filter may be offered, with the reason when it may not. */
export type InboxFilterCapability =
  | { supported: true }
  | { supported: false; reason: InboxFilterUnsupportedReason; problem?: InboxRosterProblem };

export type InboxFilterCapabilities = {
  dateRange: InboxFilterCapability;
  channel: InboxFilterCapability;
  assignee: InboxFilterCapability;
  /** The only choices the seller may pick; empty unless the matching capability is supported. */
  channelOptions: readonly InboxRosterEntry[];
  assigneeOptions: readonly InboxRosterEntry[];
};

/** A filter selection a screen wants to send; values are checked before they become a request. */
export type InboxFilterSelection = Record<string, unknown>;

/** The validated selection, using only keys the contract and roster proof allow. */
export type InboxFilterRequestPart = {
  from?: string;
  to?: string;
  channelId?: string;
  assigneeId?: string;
};

export type InboxSelectionCheck =
  | { ok: true; value: InboxFilterRequestPart }
  | { ok: false; errors: Record<string, InboxSelectionProblem> };
