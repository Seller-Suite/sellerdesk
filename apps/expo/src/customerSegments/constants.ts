import { CUSTOMER_DIRECTORY_SEARCH_MAX, CUSTOMER_DIRECTORY_SEARCH_MIN } from '@repo/contracts';

/** The existing customer-visibility permission the server also requires for segment reads (no new permission). */
export const CUSTOMER_SEGMENT_PERMISSIONS = ['inbox.read'] as const;

export const CUSTOMER_SEGMENT_SEARCH_MIN = CUSTOMER_DIRECTORY_SEARCH_MIN;
export const CUSTOMER_SEGMENT_SEARCH_MAX = CUSTOMER_DIRECTORY_SEARCH_MAX;
/** The field limit counts UTF-16 units (an emoji is two); the real limit is CUSTOMER_SEGMENT_SEARCH_MAX code points, checked on submit. */
export const CUSTOMER_SEGMENT_SEARCH_INPUT_MAX_UNITS = CUSTOMER_SEGMENT_SEARCH_MAX * 2;
/** Root of every in-memory segment read key; purged on refusal, sign-out and workspace change. */
export const CUSTOMER_SEGMENT_QUERY_KEY = 'customer-segments';
/** A bounded visit cannot follow an endless or repeating keyset chain. */
export const CUSTOMER_SEGMENT_MAX_PAGES = 20;
/** Width from which the tag list and the member list sit side by side instead of one at a time. */
export const CUSTOMER_SEGMENT_TWO_PANE_MIN_WIDTH = 1024;

export const CUSTOMER_SEGMENT_MESSAGES = {
  loading: 'Loading segments…',
  offline: 'Customer segments are unavailable until a current connection is confirmed.',
  proofFailed: 'Could not confirm access to customer segments.',
  limited: 'Showing a limited set; more matching results may exist.',
  loadingTags: 'Loading tags…',
  loadingMembers: 'Loading customers…',
  signedOut: 'Sign in and select a workspace to view customer segments.',
  forbidden: 'You do not have access to customer segments in this workspace.',
  noTags: 'No tags yet',
  noTagsHint: 'Tags on your customers appear here, with how many customers carry each one.',
  tagsFailed: 'Could not load tags.',
  tagUnavailable:
    'This tag is no longer available. Try again to refresh access and load the current tags.',
  loadMoreTags: 'Load more tags',
  chooseTag: 'Choose a tag to see the customers who carry it.',
  backToTags: 'Back to tags',
  membersFailed: 'Could not load these customers.',
  emptyTag: 'No customers have this tag',
  emptyTagHint: 'Customers who carry this tag appear here.',
  searchInvalid: `Enter ${CUSTOMER_SEGMENT_SEARCH_MIN} to ${CUSTOMER_SEGMENT_SEARCH_MAX} characters, without control characters.`,
  noResults: 'No matching customers',
  noResultsHint: 'Try a different name or phone fragment.',
  loadMore: 'Load more customers',
} as const;
