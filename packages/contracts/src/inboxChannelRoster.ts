import { z } from 'zod';

import { countCodePoints } from './customerDirectory';
import { cursorSchema } from './inbox';
import { CHANNEL_STATES, INBOX_CHANNEL_TYPES } from './inbox/constants';

/** Most channels one roster page returns, and the page size a client asks for by default. */
export const INBOX_CHANNEL_ROSTER_MAX_LIMIT = 50;
/** Most pages a client follows before it stops and says the roster is too long to show. */
export const INBOX_CHANNEL_ROSTER_MAX_PAGES = 4;
/** Longest display label a channel can have, in Unicode code points (matches the `inbox_channels` char_length check). */
export const INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH = 120;

/**
 * The query of GET /api/workspaces/:workspaceId/inbox/channels. Only a page size and a cursor are accepted: the workspace comes
 * from the path and an unknown parameter is refused, never ignored.
 */
export const inboxChannelRosterQuerySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^[1-9]\d?$/)
    .transform(Number)
    .pipe(z.int().min(1).max(INBOX_CHANNEL_ROSTER_MAX_LIMIT))
    .optional(),
  cursor: cursorSchema.max(256).optional(),
});

/** What a client asks for: a page size and an opaque cursor, both optional. */
export const inboxChannelRosterRequestSchema = z.strictObject({
  limit: z.int().min(1).max(INBOX_CHANNEL_ROSTER_MAX_LIMIT).default(INBOX_CHANNEL_ROSTER_MAX_LIMIT),
  cursor: cursorSchema.max(256).optional(),
});

/**
 * One channel a seller can filter the inbox by. These four fields are the whole public projection: no provider identity, account or
 * handle, credential, quality rating, status reason, timestamp or version ever travels in a roster.
 */
export const inboxChannelRosterItemSchema = z.strictObject({
  id: z.uuid(),
  type: z.enum(INBOX_CHANNEL_TYPES),
  // Code points, not UTF-16 units: the database counts char_length, so an emoji or other astral character counts once.
  displayName: z.string().refine((value) => {
    const points = countCodePoints(value);
    return points >= 1 && points <= INBOX_CHANNEL_DISPLAY_NAME_MAX_LENGTH;
  }),
  status: z.enum(CHANNEL_STATES),
});

/** One page of the roster, naming the workspace it was read for so a client can refuse an answer meant for another one. */
export const inboxChannelRosterPageSchema = z.strictObject({
  workspaceId: z.uuid(),
  items: z.array(inboxChannelRosterItemSchema).max(INBOX_CHANNEL_ROSTER_MAX_LIMIT),
  cursor: cursorSchema.nullable(),
});

export type InboxChannelRosterQuery = z.infer<typeof inboxChannelRosterQuerySchema>;
export type InboxChannelRosterRequest = z.input<typeof inboxChannelRosterRequestSchema>;
export type InboxChannelRosterItem = z.infer<typeof inboxChannelRosterItemSchema>;
export type InboxChannelRosterPage = z.infer<typeof inboxChannelRosterPageSchema>;
