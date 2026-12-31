/** Filter keys the model recognises, named as docs/unified-inbox/02 section 2.9 names them. */
export const INBOX_DATE_FILTER_KEYS = ['from', 'to'] as const;
export const INBOX_CHANNEL_FILTER_KEY = 'channelId';
export const INBOX_ASSIGNEE_FILTER_KEY = 'assigneeId';

/** Why a filter is not offered; the contract and the roster are checked separately. */
export const INBOX_FILTER_UNSUPPORTED = {
  CONTRACT_LACKS_FILTER: 'contract_lacks_filter',
  ROSTER_MISSING: 'roster_missing',
  ROSTER_REJECTED: 'roster_rejected',
} as const;

/** Why a roster was refused as an authority for a filter's choices. */
export const INBOX_ROSTER_PROBLEM = {
  WRONG_WORKSPACE: 'wrong_workspace',
  WRONG_SCOPE: 'wrong_scope',
  INCOMPLETE: 'incomplete',
  INVALID_ENTRY: 'invalid_entry',
  DUPLICATE_ENTRY: 'duplicate_entry',
} as const;

/** Why a chosen filter value was refused. */
export const INBOX_SELECTION_PROBLEM = {
  UNSUPPORTED_FILTER: 'unsupported_filter',
  NOT_IN_ROSTER: 'not_in_roster',
  INVALID_DATE: 'invalid_date',
  INVALID_RANGE: 'invalid_range',
} as const;

/** A roster entry id is a UUID; its label is shown to the seller and must not be blank. */
export const ROSTER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ROSTER_LABEL_MAX_LENGTH = 120;
