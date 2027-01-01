// P0 uses polling, never push. See docs/unified-inbox/04-frontend.md §5.6.
export const INBOX_REFRESH_INTERVAL_MS = 20_000;

/**
 * Whether the native app/connectivity/focus proofs for the Inbox lifecycle have been proven on a device. Nothing in this app
 * feeds the query client's online state on a device yet, so iOS and Android keep the unchanged non-polling Inbox. Keep this
 * false until the native connectivity provider is active and its device behaviour and owner approval are recorded;
 * the browser's own events make web provable.
 */
export const INBOX_NATIVE_LIFECYCLE_PROVEN = false;
