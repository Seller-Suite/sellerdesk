import type { InboxChannelRosterItem } from '@repo/contracts';

/** Plain names of the channel types and states, so a screen reader and a sighted seller hear the same thing. */
export const CHANNEL_TYPE_LABELS: Record<InboxChannelRosterItem['type'], string> = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
};

export const CHANNEL_STATUS_LABELS: Record<InboxChannelRosterItem['status'], string> = {
  connecting: 'Connecting',
  connected: 'Connected',
  reauthorization_required: 'Reconnect needed',
  disconnected: 'Disconnected',
  error: 'Needs attention',
};

export const INBOX_CHANNEL_ROSTER_STRINGS = {
  label: 'Channel',
  groupLabel: 'Filter by channel',
  all: 'All channels',
  loading: 'Loading channels',
  loadError: 'Channels could not be loaded. You can still filter by date.',
  retry: 'Retry loading channels',
  empty: 'No channels are connected yet.',
  truncated: (count: number) => `Showing the first ${count} channels.`,
  unavailable: 'The selected channel is no longer available. Choose another or all channels.',
  chip: (name: string) => `Channel ${name}`,
  chipUnknown: 'Channel filter',
  option: (name: string, type: string, status: string) => `${name}, ${type}, ${status}`,
} as const;
