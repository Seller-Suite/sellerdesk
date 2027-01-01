import { InboxTab } from '@repo/contracts';

// Longest term the search box accepts (the shared contract, docs/unified-inbox/02 §2.10, checks the same bound).
export const SEARCH_MAX_LENGTH = 100;

// Messages loaded per timeline page; conversation pages are sized by the list reader in ../filters.
export const TIMELINE_PAGE_SIZE = 30;

// The four main filters in display order; no other main tab exists (AGENTS.md §7).
export const INBOX_TABS = [
  { key: InboxTab.ALL, countKey: 'all' },
  { key: InboxTab.UNREAD, countKey: 'unread' },
  { key: InboxTab.NEEDS_ACTION, countKey: 'needsAction' },
  { key: InboxTab.RESOLVED, countKey: 'resolved' },
] as const;

// Roots of every inbox query key, so one prefix invalidates a workspace's inbox.
export const INBOX_QUERY_ROOT = 'inbox';

// Root of the member proof's cache key. It is deliberately not the inbox root, so a brief outage that purges the inbox cache keeps the proof.
export const MEMBER_PROOF_QUERY_ROOT = 'inbox-member-proof';

// Request header naming the member this session was proved to be; the server refuses a read for any other member.
export const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';
