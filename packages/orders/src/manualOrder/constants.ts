import type { Permission } from '@repo/contracts';

/** What the server requires for the private customer search (mirrors the API's order-customers route); without all three nothing is sent. */
export const CUSTOMER_PICKER_REQUIRED_PERMISSIONS = [
  'orders.read',
  'orders.create',
  'inbox.read',
] as const satisfies readonly Permission[];

/** Copy for every state of the customer picker; server messages are never shown, only these. */
export const CUSTOMER_PICKER_STRINGS = {
  title: 'Customer',
  searchLabel: 'Search customers',
  searchHint: 'Search by name or part of a phone number, then press Search.',
  searchPlaceholder: 'Name or phone number',
  searchButton: 'Search',
  clearSearchLabel: 'Clear customer search',
  searching: 'Searching customers…',
  invalidSearch: 'Enter at least 3 characters to search.',
  invalidSearchServer: 'That search could not be used. Check it and try again.',
  noResults: 'No customers match that search. Check it or refine your search.',
  refineHint: (shown: number) =>
    `Showing the first ${shown} matches. Refine your search to narrow the results.`,
  resultsLabel: 'Matching customers',
  selectedHeading: 'Selected customer',
  guestHeading: 'No customer selected',
  guestSelectedBody: 'Local preview only. Creating an order requires a saved customer.',
  guestButton: 'Preview without a customer',
  clearSelectionButton: 'Clear selection',
  clearSelectionLabel: 'Clear the selected customer',
  retryButton: 'Try again',
  noPhone: 'No phone number on file',
  refused: 'You cannot look up customers in this workspace.',
  signedOut: 'Your session has ended. Sign in again to look up customers.',
  notFound: 'This workspace could not be found. Reopen it and try again.',
  gate: 'Customer lookup is not available yet.',
  network: 'The search could not reach the server. Check your connection and try again.',
  unknown: 'The search failed. Try again.',
} as const;

/** The accessible name of a result row, which says what pressing it does. */
export const CUSTOMER_PICKER_SELECT_LABEL_PREFIX = 'Select';
