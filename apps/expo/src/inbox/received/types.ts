import type { InboxSearchState } from '../filters/types';
import type { InboxTab, TimelineItem } from '@repo/contracts';
import type { InboxActionOpening } from './actionOpening';
import type { InboxFilterMemory } from '../filters/filterMemory';

// Cancels an in-flight read when the screen or the query that owns it goes away. expectedMemberId is the member the seller's
// session selected; the request names it and an answer for any other member is refused.
export type RequestOptions = {
  signal?: AbortSignal;
  expectedMemberId?: string;
  isCurrent?: () => boolean;
};

// One newest-first page of a conversation's timeline.
export type TimelinePage = { items: TimelineItem[]; cursor: string | null };

// The newest message the seller has seen when they open a conversation.
export type MarkReadInput = { throughMessageId: string };

// A read request as the screen makes it: the message plus the registration generation of the thread that asked,
// so a callback kept from an earlier registration of the thread can be told apart at send time.
export type MarkReadRequest = MarkReadInput & { generation: object | number };

// The refusal state of one identity, shared by every mount of that identity.
export type RefusalLatch = {
  isDenied: () => boolean;
  latchDenied: () => void;
  bindMember?: (memberId: string) => boolean;
  subscribe: (listener: () => void) => () => void;
};

// One visit to the inbox by one user in one workspace with one API client and permission set. It is inactive until registered
// (isRetired is true), open while registered and not refused (isOpen), and a refusal latches it shut.
export type InboxVisit = {
  id: number;
  isDenied: () => boolean;
  isRetired: () => boolean;
  isOpen: () => boolean;
  latchDenied: () => void;
  bindMember?: (memberId: string) => boolean;
  activate: () => void;
  retire: () => void;
  subscribe: (listener: () => void) => () => void;
};

// Who is reading which workspace in which visit; every cache key and request carries it so tenants and visits never mix.
export type InboxScope = {
  userId: string;
  sessionId?: string;
  workspaceId: string;
  visitId: number;
  timezone: string;
  canMarkRead: boolean;
  // The member this session was proved to be in this workspace; every read names it.
  memberId: string;
  commandOpening?: InboxActionOpening;
  /** Opaque child opening; private detail/timeline cache partitions may never revive after selection ABA. */
  threadOpeningId?: string;
  permissionFingerprint?: string;
};

// A timeline entry the screen can draw: a message or a quiet activity line.
export type TimelineEntry = TimelineItem;

// A seller action on the open conversation, with the registration generation of the thread that asked (see MarkReadRequest).
export type ConversationAction = 'resolve' | 'reopen' | 'unread';
export type ConversationActionRequest = {
  action: ConversationAction;
  generation: object | number;
  opening: object;
};

/** In-memory controls for one exact signed-in root/selection only. No customer records or cursor pages.
 * Reconnect restores the controls only after a fresh same-member proof; root/selection change discards the object.
 */
export type InboxReaderMemory = {
  getConversationId: () => string | undefined;
  setConversationId: (id?: string) => void;
  getTab: () => InboxTab | undefined;
  setTab: (tab: InboxTab) => void;
  filters: InboxFilterMemory;
  getSearch: () => InboxSearchState | undefined;
  setSearch: (search: InboxSearchState) => void;
  hasMemberProof: () => boolean;
  markMemberProved: () => void;
};
