import { InboxTab, type InboxConversationListItem } from '@repo/contracts';

import { receivedStrings } from './strings';
import type { TimelineEntry } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MASK_VISIBLE_DIGITS = 4;

// Builds a date formatter in the workspace timezone, falling back to the device zone if the name is unknown.
function createFormatter(options: Intl.DateTimeFormatOptions, timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-IN', { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat('en-IN', options);
  }
}

// Hides all but the last digits of a phone number so a list on a shared screen does not show it in full.
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= MASK_VISIBLE_DIGITS) return '••••';
  return `••••${digits.slice(-MASK_VISIBLE_DIGITS)}`;
}

// The name a conversation shows: the linked customer, then the contact's name or handle, then a masked number.
export function resolveConversationName(
  item: Pick<InboxConversationListItem, 'customer' | 'contact'>
): string {
  const { customer, contact } = item;
  return (
    customer?.displayName ||
    contact.displayName ||
    contact.handle ||
    (contact.phone ? maskPhone(contact.phone) : receivedStrings.unknownContact)
  );
}

// The line under the name: the last message, with a "You" prefix for what the seller sent and a label for non-text kinds.
export function resolveConversationPreview(
  item: Pick<
    InboxConversationListItem,
    'lastMessagePreview' | 'lastMessageKind' | 'lastMessageDirection'
  >
): string {
  const { lastMessagePreview, lastMessageKind, lastMessageDirection } = item;
  const body =
    lastMessagePreview ||
    (lastMessageKind && lastMessageKind !== 'text' ? describeMessageKind(lastMessageKind) : '');
  if (!body) return '';
  return lastMessageDirection === 'outgoing' ? `You: ${body}` : body;
}

// A short plain label for a message that carries no text of its own.
export function describeMessageKind(kind: string): string {
  if (kind === 'media') return 'Media';
  if (kind === 'template') return 'Template message';
  if (kind === 'location') return 'Location';
  if (kind === 'contact_card') return 'Contact card';
  return receivedStrings.unsupportedMessage;
}

// Time for a conversation row: the clock time today, the weekday within a week, otherwise the date.
export function formatConversationTime(iso: string, now: Date, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const age = now.getTime() - date.getTime();
  if (age < DAY_MS)
    return createFormatter({ hour: 'numeric', minute: '2-digit' }, timeZone).format(date);
  if (age < WEEK_MS) return createFormatter({ weekday: 'short' }, timeZone).format(date);
  return createFormatter({ day: 'numeric', month: 'short' }, timeZone).format(date);
}

// Time for a message bubble: the date and the clock time in the workspace timezone.
export function formatMessageTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return createFormatter(
    { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
    timeZone
  ).format(date);
}

// Chooses the empty-state wording for a filter tab.
export function resolveEmptyMessage(tab: InboxTab): string {
  if (tab === InboxTab.UNREAD) return receivedStrings.emptyUnread;
  if (tab === InboxTab.NEEDS_ACTION) return receivedStrings.emptyNeedsAction;
  if (tab === InboxTab.RESOLVED) return receivedStrings.emptyResolved;
  return receivedStrings.emptyAll;
}

// Flattens pages of newest-first timeline items, dropping messages a refetch delivered twice. The thread list is inverted, so newest-first is its data order.
export function dedupeTimelineNewestFirst(pages: readonly (readonly TimelineEntry[])[]) {
  const seen = new Set<string>();
  const entries: TimelineEntry[] = [];
  for (const entry of pages.flat()) {
    const id = entry.kind === 'message' ? entry.message.id : entry.event.id;
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push(entry);
  }
  return entries;
}

// The newest message of the first timeline page, which is what opening the conversation marks as read.
export function findNewestMessageId(firstPage: readonly TimelineEntry[] | undefined) {
  for (const entry of firstPage ?? []) if (entry.kind === 'message') return entry.message.id;
  return undefined;
}

// What must all be true before the inbox marks a thread read on its own: an authorised seller, an open visit, a thread that is
// still the active one on an active app, fresh successful reads of both the detail and the messages, and a message not yet marked.
export type AutoMarkReadState = {
  canMarkRead: boolean;
  visitOpen: boolean;
  threadActive: boolean;
  appActive: boolean;
  detailFresh: boolean;
  timelineFresh: boolean;
  needsRead: boolean;
  newestMessageId: string | undefined;
  markedThroughMessageId: string | undefined;
};

// Decides whether to mark a thread read now.
export function canAutoMarkRead(state: AutoMarkReadState): boolean {
  return (
    state.canMarkRead &&
    state.visitOpen &&
    state.threadActive &&
    state.appActive &&
    state.detailFresh &&
    state.timelineFresh &&
    state.needsRead &&
    state.newestMessageId !== undefined &&
    state.newestMessageId !== state.markedThroughMessageId
  );
}

// Tells whether the server's answer about this session names the workspace the seller selected and grants inbox.read there. Anything
// else is a changed scope and the inbox stays hidden. The server still checks permission again on every read and write.
export function isMemberProofCurrent(
  capability: { workspaceId: string; permissions: readonly string[] },
  workspaceId: string
): boolean {
  return (
    capability.workspaceId.toLowerCase() === workspaceId.toLowerCase() &&
    capability.permissions.includes('inbox.read')
  );
}
