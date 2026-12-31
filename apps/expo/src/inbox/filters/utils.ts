import {
  inboxConversationSearchRequestSchema,
  inboxConversationsRequestSchema,
} from '@repo/contracts';

import { INBOX_FILTER_STRINGS } from './constants';
import type {
  InboxSearchAction,
  InboxSearchState,
  InboxFilterAction,
  InboxFilterDraft,
  InboxFilterDraftResult,
  InboxFilterState,
  InboxFilterValue,
} from './types';

/** Drops empty values so equal filters always compare and key the same. */
export function normalizeInboxFilter(value: InboxFilterValue): InboxFilterValue {
  const channelId = value.channelId?.trim();
  const from = value.from?.trim();
  const to = value.to?.trim();
  return {
    ...(channelId ? { channelId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

/** Reports whether two filters select the same conversations. */
export function areInboxFiltersEqual(a: InboxFilterValue, b: InboxFilterValue): boolean {
  const left = normalizeInboxFilter(a);
  const right = normalizeInboxFilter(b);
  return left.channelId === right.channelId && left.from === right.from && left.to === right.to;
}

/** Counts active secondary filters: the channel is one and the date range is one. */
export function countActiveInboxFilters(value: InboxFilterValue): number {
  const { channelId, from, to } = normalizeInboxFilter(value);
  return (channelId ? 1 : 0) + (from || to ? 1 : 0);
}

/** Turns a stored filter into the sheet's text fields. */
export function draftFromInboxFilter(value: InboxFilterValue): InboxFilterDraft {
  return { from: value.from ?? '', to: value.to ?? '' };
}

/**
 * Validates typed dates against the same contract the adapter and server use. Blank fields mean no bound;
 * a non-blank field must be a real calendar date, and when both are set the before date must be later.
 * The sheet only edits dates, so the applied channel is carried through unchanged.
 */
export function validateInboxFilterDraft(
  draft: InboxFilterDraft,
  current: InboxFilterValue = {}
): InboxFilterDraftResult {
  const from = draft.from.trim();
  const to = draft.to.trim();
  const result = inboxConversationsRequestSchema.safeParse({
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  });
  if (!result.success) {
    const errors: { from?: string; to?: string } = {};
    for (const issue of result.error.issues) {
      if (issue.path[0] === 'from') errors.from = INBOX_FILTER_STRINGS.fromInvalid;
      else if (issue.path[0] === 'to')
        errors.to =
          from && issue.code === 'custom'
            ? INBOX_FILTER_STRINGS.rangeInvalid
            : INBOX_FILTER_STRINGS.toInvalid;
    }
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: normalizeInboxFilter({ channelId: current.channelId, from, to }),
  };
}

/**
 * Applies one filter action. A sheet action carries the session it was created for and is ignored once
 * that opening has closed, so a retained callback cannot change the filter. The generation rises only when
 * the applied value actually changes.
 */
export function reduceInboxFilters(
  state: InboxFilterState,
  action: InboxFilterAction
): InboxFilterState {
  if (action.type === 'open') {
    if (state.sheetSession !== null) return state;
    const session = state.sessions + 1;
    return { ...state, sessions: session, sheetSession: session };
  }
  if (state.sheetSession === null || action.session !== state.sheetSession) return state;
  if (action.type === 'close') return { ...state, sheetSession: null };
  const applied = normalizeInboxFilter(action.type === 'reset' ? {} : action.value);
  const changed = !areInboxFiltersEqual(applied, state.applied);
  return {
    ...state,
    applied: changed ? applied : state.applied,
    generation: changed ? state.generation + 1 : state.generation,
    sheetSession: null,
  };
}

/** Thrown when a read stopped being the mounted reader's current one; it is never a denial and never cached as data. */
export class StaleInboxReadError extends Error {
  /** Creates the marker for a read whose key, readiness, visit or signal is no longer live. */
  constructor() {
    super('The inbox read is no longer current.');
    this.name = 'StaleInboxReadError';
  }
}

/** Returns the trimmed search term when the typed text is a valid one under the shared contract, otherwise undefined. */
export function parseInboxSearchDraft(text: string): string | undefined {
  const result = inboxConversationSearchRequestSchema.safeParse({ q: text });
  return result.success ? result.data.q : undefined;
}

/**
 * Applies one search action. Editing only changes the draft. A submit of blank text clears the applied search, a submit of an
 * invalid term is refused and changes nothing else, and a valid term becomes the committed one; the generation rises only when the
 * committed term actually changes, so submitting the same term again reads nothing new.
 */
export function reduceInboxSearch(
  state: InboxSearchState,
  action: InboxSearchAction
): InboxSearchState {
  if (action.type === 'edit') return { ...state, draft: action.text, invalid: false };
  if (action.type === 'clear' || (action.type === 'submit' && !state.draft.trim())) {
    if (state.committed === undefined && state.draft === '' && !state.invalid) return state;
    return {
      draft: '',
      committed: undefined,
      generation: state.committed === undefined ? state.generation : state.generation + 1,
      invalid: false,
    };
  }
  const term = parseInboxSearchDraft(state.draft);
  if (term === undefined) return { ...state, invalid: true };
  if (term === state.committed) return { ...state, invalid: false };
  return { ...state, committed: term, generation: state.generation + 1, invalid: false };
}
