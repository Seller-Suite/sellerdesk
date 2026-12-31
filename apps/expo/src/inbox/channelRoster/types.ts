import type { InboxChannelRosterItem } from '@repo/contracts';

/** Where the roster read stands: not asked yet, loading, usable, usable but empty, or failed. */
export type InboxChannelRosterStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

/** One finished roster read: the channels in the order the server gave them, and whether more existed beyond the page cap. */
export type InboxChannelRosterRead = {
  channels: InboxChannelRosterItem[];
  truncated: boolean;
};

/** What the selector and the filter chip need from the roster reader. */
export type InboxChannelRosterView = {
  status: InboxChannelRosterStatus;
  channels: readonly InboxChannelRosterItem[];
  truncated: boolean;
  /** Asks for a fresh read; a callback from an earlier epoch or a closed visit does nothing. */
  refresh: () => void;
  /** Retries a failed read. */
  retry: () => void;
};
