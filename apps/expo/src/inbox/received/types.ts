import type { TimelineItem } from '@repo/contracts';

// Cancels an in-flight read when the screen or the query that owns it goes away.
export type RequestOptions = { signal?: AbortSignal };

// One newest-first page of a conversation's timeline.
export type TimelinePage = { items: TimelineItem[]; cursor: string | null };

// The newest message the seller has seen when they open a conversation.
export type MarkReadInput = { throughMessageId: string };

// A read request as the screen makes it: the message plus the registration generation of the thread that asked,
// so a callback kept from an earlier registration of the thread can be told apart at send time.
export type MarkReadRequest = MarkReadInput & { generation: number };

// The refusal state of one identity, shared by every mount of that identity.
export type RefusalLatch = {
  isDenied: () => boolean;
  latchDenied: () => void;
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
  activate: () => void;
  retire: () => void;
  subscribe: (listener: () => void) => () => void;
};

// Who is reading which workspace in which visit; every cache key and request carries it so tenants and visits never mix.
export type InboxScope = {
  userId: string;
  workspaceId: string;
  visitId: number;
  timezone: string;
  canMarkRead: boolean;
};

// A timeline entry the screen can draw: a message or a quiet activity line.
export type TimelineEntry = TimelineItem;
