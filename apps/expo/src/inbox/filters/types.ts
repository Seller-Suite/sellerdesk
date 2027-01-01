/** The supported, applied secondary filters. `channelId` is typed for the day a channel roster read exists. */
export type InboxFilterValue = {
  channelId?: string;
  from?: string;
  to?: string;
};

/** Text exactly as typed into the sheet's date fields. */
export type InboxFilterDraft = {
  from: string;
  to: string;
};

/** Inline messages for the date fields that failed validation. */
export type InboxFilterErrors = {
  from?: string;
  to?: string;
};

/** Outcome of validating a draft: a normalized value, or the field errors that block applying it. */
export type InboxFilterDraftResult =
  { ok: true; value: InboxFilterValue } | { ok: false; errors: InboxFilterErrors };

/**
 * Applied filters plus two monotonic counters. `generation` rises whenever the applied value changes and
 * is part of the list query key, so each change starts a fresh cursor and a retired generation can never
 * be reused (A to B to A is generation 0, 1, 2). `sessions` numbers each opening of the sheet so a callback
 * kept from an earlier opening is ignored.
 */
export type InboxFilterState = {
  applied: InboxFilterValue;
  generation: number;
  sessions: number;
  sheetSession: number | null;
};

export type InboxFilterAction =
  | { type: 'open' }
  | { type: 'close'; session: number }
  | { type: 'apply'; session: number; value: InboxFilterValue }
  | { type: 'reset'; session: number };

/**
 * What the filter state and the list reader need from the Inbox visit they run in: whether the visit was
 * refused, a way to latch a refusal for the whole identity, and whether the visit is still open right now.
 */
export type InboxReadVisit = {
  refused: boolean;
  refuse: () => void;
  isCurrent: () => boolean;
  signal?: AbortSignal;
};

/**
 * The search the seller typed (draft) and the search that is applied (committed). Only an explicit submit moves the draft to the
 * committed term, which is the only thing a read ever carries. `generation` rises whenever the committed term changes, so it joins
 * the list epoch; `invalid` is set when a submit was refused locally.
 */
export type InboxSearchState = {
  draft: string;
  committed: string | undefined;
  generation: number;
  invalid: boolean;
};

export type InboxSearchAction =
  { type: 'edit'; text: string } | { type: 'submit' } | { type: 'clear' };
