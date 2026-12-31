import type { InboxFilterState, InboxSearchState } from './types';

/** Conversations fetched per page, and the most pages one view loads before it stops and says so. */
export const INBOX_LIST_PAGE_SIZE = 30;
export const INBOX_LIST_MAX_PAGES = 20;

/**
 * Channel read gap (staged, not a defect): the list route accepts `channelId`, but no authorized read
 * returns the workspace's channel roster (`inboxChannelSchema` is still an id-only stub and no channels
 * route exists). The sheet therefore offers dates only and never derives channel choices from loaded
 * conversation pages, which would hide channels without recent conversations. Offer the channel filter
 * only once a real, workspace-authorized channel list read exists.
 */
export const INBOX_CHANNEL_FILTER_READ_GAP =
  'No authorized channel roster read exists yet; the channel filter stays hidden.';

export const INBOX_FILTER_STRINGS = {
  open: 'Filters',
  openActive: (count: number) => `Filters, ${count} active`,
  sheetTitle: 'Filter conversations',
  closeLabel: 'Close filters',
  intro: 'Dates use your workspace time zone. Search and the four tabs are kept.',
  fromLabel: 'From date (included)',
  toLabel: 'Before date (not included)',
  datePlaceholder: 'YYYY-MM-DD',
  dateHint: 'Use the format YYYY-MM-DD.',
  fromInvalid: 'Enter a real date as YYYY-MM-DD.',
  toInvalid: 'Enter a real date as YYYY-MM-DD.',
  rangeInvalid: 'The before date must be later than the from date.',
  apply: 'Apply filters',
  reset: 'Reset filters',
  chipFrom: (date: string) => `From ${date}`,
  chipTo: (date: string) => `Before ${date}`,
} as const;

/** Longest text a date field accepts (YYYY-MM-DD). */
export const INBOX_DATE_FIELD_MAX_LENGTH = 10;

/** No applied filter, generation zero and the sheet closed. */
export const INITIAL_INBOX_FILTER_STATE: InboxFilterState = {
  applied: {},
  generation: 0,
  sessions: 0,
  sheetSession: null,
};

/** No search typed, none applied and generation zero. */
export const INITIAL_INBOX_SEARCH_STATE: InboxSearchState = {
  draft: '',
  committed: undefined,
  generation: 0,
  invalid: false,
};
