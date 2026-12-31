import type { InboxChannelRosterItem } from '@repo/contracts';

/** Where the roster read stands: not asked yet, loading, usable, usable but empty, or failed. */
export type InboxChannelRosterStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

/** One finished roster read: the channels in the order the server gave them, and whether more existed beyond the page cap. */
export type InboxChannelRosterRead = {
  channels: InboxChannelRosterItem[];
  truncated: boolean;
  /** Rises with every successful read of one reader, so a roster read can be told apart from the one before it. */
  token: number;
};

/** What the selector and the filter chip need from the roster reader. */
export type InboxChannelRosterView = {
  status: InboxChannelRosterStatus;
  channels: readonly InboxChannelRosterItem[];
  truncated: boolean;
  /**
   * Names the settled read the choices come from. It is defined only while the status is ready or empty, which now means a
   * read is not in flight (a refetch, a paused read or a lost connection reports loading), and it differs for every read.
   */
  token: number | undefined;
  /**
   * Reads the same proof synchronously from the live cache: the token of the current settled read, or undefined while a read is
   * running, paused, failed, retired or the visit is closed. A handler compares it with the token it was rendered with.
   */
  currentToken: () => number | undefined;
  /** Asks for a fresh read; a callback from an earlier epoch or a closed visit does nothing. */
  refresh: () => void;
  /** Retries a failed read. */
  retry: () => void;
};
