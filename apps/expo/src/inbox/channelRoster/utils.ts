import type { InboxChannelRosterItem } from '@repo/contracts';

import {
  CHANNEL_STATUS_LABELS,
  CHANNEL_TYPE_LABELS,
  INBOX_CHANNEL_ROSTER_STRINGS,
} from './constants';
import type { InboxChannelRosterStatus } from './types';

/** Finds a channel by id, ignoring the letter case of the identifier. */
export function findRosterChannel(
  channels: readonly InboxChannelRosterItem[],
  channelId: string | undefined
): InboxChannelRosterItem | undefined {
  if (!channelId) return undefined;
  const wanted = channelId.toLowerCase();
  return channels.find((channel) => channel.id.toLowerCase() === wanted);
}

/** Spoken and visible description of one channel: its name, its type and its state. */
export function describeRosterChannel(channel: InboxChannelRosterItem): string {
  return INBOX_CHANNEL_ROSTER_STRINGS.option(
    channel.displayName,
    CHANNEL_TYPE_LABELS[channel.type],
    CHANNEL_STATUS_LABELS[channel.status]
  );
}

/** Label of the applied channel's chip: it names the channel when the roster knows it and stays generic otherwise. */
export function channelChipLabel(
  channels: readonly InboxChannelRosterItem[],
  channelId: string
): string {
  const channel = findRosterChannel(channels, channelId);
  return channel
    ? INBOX_CHANNEL_ROSTER_STRINGS.chip(channel.displayName)
    : INBOX_CHANNEL_ROSTER_STRINGS.chipUnknown;
}

/**
 * Decides which channel the sheet applies. While the roster is not authoritative (loading, failed or not read) the applied
 * channel is carried through unchanged, because the selector is not shown and cannot change it. Once the roster is ready or
 * known to be empty it is the only authority: no choice stays no choice, and a choice is accepted only when the current roster
 * still contains it, in the roster's own spelling; anything else is refused so the list is never filtered by a channel this
 * workspace does not have.
 */
export function resolveChannelForApply({
  draft,
  applied,
  status,
  channels,
}: {
  draft: string | undefined;
  applied: string | undefined;
  status: InboxChannelRosterStatus;
  channels: readonly InboxChannelRosterItem[];
}): { ok: true; channelId: string | undefined } | { ok: false } {
  if (status !== 'ready' && status !== 'empty') return { ok: true, channelId: applied };
  if (!draft) return { ok: true, channelId: undefined };
  const channel = findRosterChannel(channels, draft);
  return channel ? { ok: true, channelId: channel.id } : { ok: false };
}
