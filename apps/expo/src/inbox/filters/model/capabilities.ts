import {
  inboxConversationSearchRequestSchema,
  inboxConversationsRequestSchema,
} from '@repo/contracts';

import {
  INBOX_ASSIGNEE_FILTER_KEY,
  INBOX_CHANNEL_FILTER_KEY,
  INBOX_DATE_FILTER_KEYS,
  INBOX_FILTER_UNSUPPORTED,
  INBOX_ROSTER_PROBLEM,
  INBOX_SELECTION_PROBLEM,
  ROSTER_ID_PATTERN,
  ROSTER_LABEL_MAX_LENGTH,
} from './constants';
import type {
  InboxFilterCapabilities,
  InboxFilterCapability,
  InboxFilterContract,
  InboxFilterRequestPart,
  InboxFilterSelection,
  InboxRosterCheck,
  InboxRosterEntry,
  InboxRosterRead,
  InboxSelectionCheck,
  InboxSelectionProblem,
} from './types';

const UNSUPPORTED: InboxFilterCapability = {
  supported: false,
  reason: INBOX_FILTER_UNSUPPORTED.CONTRACT_LACKS_FILTER,
};

/** Reads which keys the real strict list and search request schemas accept; nothing is assumed. */
export function readInboxFilterContract(): InboxFilterContract {
  return {
    listKeys: Object.keys(inboxConversationsRequestSchema.shape),
    searchKeys: Object.keys(inboxConversationSearchRequestSchema.shape),
  };
}

// A filter key is real only when both the GET list and the POST search accept it, since one filter drives both reads.
function contractAccepts(contract: InboxFilterContract, ...keys: readonly string[]): boolean {
  return keys.every((key) => contract.listKeys.includes(key) && contract.searchKeys.includes(key));
}

/**
 * Checks that a roster is complete, belongs to this workspace and scope, and has well-formed unique entries. A roster that fails
 * any check is refused whole, so a stale, partial or foreign list can never supply a filter's choices.
 */
export function checkInboxRoster(
  roster: InboxRosterRead,
  expected: { workspaceId: string; scopeKey: string }
): InboxRosterCheck {
  if (roster.workspaceId !== expected.workspaceId)
    return { ok: false, problem: INBOX_ROSTER_PROBLEM.WRONG_WORKSPACE };
  if (roster.scopeKey !== expected.scopeKey)
    return { ok: false, problem: INBOX_ROSTER_PROBLEM.WRONG_SCOPE };
  if (roster.cursor !== null) return { ok: false, problem: INBOX_ROSTER_PROBLEM.INCOMPLETE };
  const seen = new Set<string>();
  const entries: InboxRosterEntry[] = [];
  for (const item of roster.items) {
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (
      typeof item.id !== 'string' ||
      !ROSTER_ID_PATTERN.test(item.id) ||
      !label ||
      label.length > ROSTER_LABEL_MAX_LENGTH
    )
      return { ok: false, problem: INBOX_ROSTER_PROBLEM.INVALID_ENTRY };
    const identity = item.id.toLowerCase();
    if (seen.has(identity)) return { ok: false, problem: INBOX_ROSTER_PROBLEM.DUPLICATE_ENTRY };
    seen.add(identity);
    entries.push({ id: item.id, label });
  }
  return { ok: true, entries };
}

// Decides a roster-backed filter: the strict contract must accept the key, and an authoritative roster must supply the choices.
function rosterBacked(
  contract: InboxFilterContract,
  key: string,
  roster: InboxRosterRead | undefined,
  expected: { workspaceId: string; scopeKey: string }
): { capability: InboxFilterCapability; options: readonly InboxRosterEntry[] } {
  if (!contractAccepts(contract, key)) return { capability: UNSUPPORTED, options: [] };
  if (!roster)
    return {
      capability: { supported: false, reason: INBOX_FILTER_UNSUPPORTED.ROSTER_MISSING },
      options: [],
    };
  const checked = checkInboxRoster(roster, expected);
  if (!checked.ok)
    return {
      capability: {
        supported: false,
        reason: INBOX_FILTER_UNSUPPORTED.ROSTER_REJECTED,
        problem: checked.problem,
      },
      options: [],
    };
  // An empty roster has nothing to choose, so the filter is not offered.
  if (checked.entries.length === 0)
    return {
      capability: { supported: false, reason: INBOX_FILTER_UNSUPPORTED.ROSTER_MISSING },
      options: [],
    };
  return { capability: { supported: true }, options: checked.entries };
}

/**
 * Works out which secondary filters may be offered. Dates need only the strict contract; the channel and assignee filters need the
 * contract to accept their key and an authoritative roster read for this workspace and scope, never choices inferred from rows.
 */
export function resolveInboxFilterCapabilities({
  contract,
  workspaceId,
  scopeKey,
  rosters = {},
}: {
  contract: InboxFilterContract;
  workspaceId: string;
  scopeKey: string;
  rosters?: { channel?: InboxRosterRead; assignee?: InboxRosterRead };
}): InboxFilterCapabilities {
  const expected = { workspaceId, scopeKey };
  const channel = rosterBacked(contract, INBOX_CHANNEL_FILTER_KEY, rosters.channel, expected);
  const assignee = rosterBacked(contract, INBOX_ASSIGNEE_FILTER_KEY, rosters.assignee, expected);
  return {
    dateRange: contractAccepts(contract, ...INBOX_DATE_FILTER_KEYS)
      ? { supported: true }
      : UNSUPPORTED,
    channel: channel.capability,
    assignee: assignee.capability,
    channelOptions: channel.options,
    assigneeOptions: assignee.options,
  };
}

// Finds the roster entry a chosen id names, ignoring letter case, or undefined when it is not offered.
function findOption(
  options: readonly InboxRosterEntry[],
  value: unknown
): InboxRosterEntry | undefined {
  if (typeof value !== 'string') return undefined;
  const wanted = value.toLowerCase();
  return options.find((option) => option.id.toLowerCase() === wanted);
}

/**
 * Validates what a screen wants to filter by against the capabilities. Any key that is not offered (a guessed status, an assignee the
 * server does not accept, a channel without a roster) is refused rather than dropped, a channel or assignee must be one of the roster's
 * choices, and dates must be real and ordered. Only a fully valid selection yields a request part.
 */
export function validateInboxFilterSelection(
  selection: InboxFilterSelection,
  capabilities: InboxFilterCapabilities
): InboxSelectionCheck {
  const errors: Record<string, InboxSelectionProblem> = {};
  const value: InboxFilterRequestPart = {};
  const offered = new Set<string>();
  if (capabilities.dateRange.supported) INBOX_DATE_FILTER_KEYS.forEach((key) => offered.add(key));
  if (capabilities.channel.supported) offered.add(INBOX_CHANNEL_FILTER_KEY);
  if (capabilities.assignee.supported) offered.add(INBOX_ASSIGNEE_FILTER_KEY);
  for (const key of Object.keys(selection)) {
    if (selection[key] === undefined) continue;
    if (!offered.has(key)) errors[key] = INBOX_SELECTION_PROBLEM.UNSUPPORTED_FILTER;
  }
  const choose = (key: 'channelId' | 'assigneeId', options: readonly InboxRosterEntry[]) => {
    if (!offered.has(key) || selection[key] === undefined) return;
    const entry = findOption(options, selection[key]);
    if (entry) value[key] = entry.id;
    else errors[key] = INBOX_SELECTION_PROBLEM.NOT_IN_ROSTER;
  };
  choose(INBOX_CHANNEL_FILTER_KEY, capabilities.channelOptions);
  choose(INBOX_ASSIGNEE_FILTER_KEY, capabilities.assigneeOptions);
  if (capabilities.dateRange.supported) {
    const dates = { from: selection.from, to: selection.to };
    for (const key of INBOX_DATE_FILTER_KEYS) {
      const date = dates[key];
      if (date === undefined) continue;
      const parsed = inboxConversationsRequestSchema.safeParse({ [key]: date });
      if (typeof date !== 'string' || !parsed.success)
        errors[key] = INBOX_SELECTION_PROBLEM.INVALID_DATE;
      else value[key] = date;
    }
    if (value.from && value.to && value.from >= value.to)
      errors.to = INBOX_SELECTION_PROBLEM.INVALID_RANGE;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}
