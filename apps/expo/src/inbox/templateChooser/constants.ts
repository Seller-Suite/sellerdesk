/** Templates requested per page. */
export const TEMPLATE_PAGE_SIZE = 25;
/** Wait after the last keystroke before the search is sent. */
export const TEMPLATE_SEARCH_DEBOUNCE_MS = 300;
/** Query-key prefix; every key then carries user, workspace, channel, language and search. */
export const TEMPLATE_QUERY_KEY = 'inbox-template-chooser';
/** The most automatic retries for a server-side failure; client errors are never retried. */
export const TEMPLATE_MAX_RETRIES = 2;
/** Statuses that mean the server refused the private read, as opposed to a transient failure. */
export const TEMPLATE_REFUSAL_STATUSES: readonly number[] = [401, 403, 404];
/** The workspace permission the chooser needs before it requests anything. */
export const TEMPLATE_READ_PERMISSION = 'inbox.read';
