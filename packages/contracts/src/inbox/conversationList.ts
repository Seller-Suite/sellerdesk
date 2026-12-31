import { z } from 'zod';

import { InboxTab } from '../enums';
import { cursorSchema, inboxConversationListItemSchema, inboxCountsSchema } from '../inbox';

import {
  INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT,
  INBOX_CONVERSATION_PAGE_MAX_LIMIT,
  INBOX_CURSOR_MAX_LENGTH,
  INBOX_SEARCH_MAX_LENGTH,
  INBOX_SEARCH_MIN_LENGTH,
} from './constants';

/**
 * The supported Inbox list request. Only the P0 filters the server accepts exist: `channelId`, and `from`
 * and `to` as plain calendar dates the server reads in the workspace time zone (`from` included, `to`
 * excluded). The assignee, label and priority filters are P1 and the server answers them with 422, so a
 * strict object turns any unknown key into a local error instead of a silently ignored one.
 */
export const inboxConversationsRequestSchema = z
  .strictObject({
    limit: z
      .int()
      .min(1)
      .max(INBOX_CONVERSATION_PAGE_MAX_LIMIT)
      .default(INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT),
    cursor: cursorSchema.max(INBOX_CURSOR_MAX_LENGTH).optional(),
    tab: z.enum(InboxTab).optional(),
    q: z
      .string()
      .trim()
      .min(INBOX_SEARCH_MIN_LENGTH)
      .max(INBOX_SEARCH_MAX_LENGTH)
      .refine((value) => !value.includes('\0'))
      .optional(),
    channelId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((request) => !request.from || !request.to || request.from < request.to, {
    path: ['to'],
    message: 'The to date must be after the from date.',
  });
export type InboxConversationsRequest = z.input<typeof inboxConversationsRequestSchema>;

/** One page of conversations with the server-issued cursor and the filter-independent tab counts. */
export const inboxConversationsPageSchema = z.object({
  items: z.array(inboxConversationListItemSchema).max(INBOX_CONVERSATION_PAGE_MAX_LIMIT),
  cursor: cursorSchema.nullable(),
  counts: inboxCountsSchema,
});
export type InboxConversationsPage = z.infer<typeof inboxConversationsPageSchema>;

/**
 * The private conversation search request, sent only as a JSON body (never in a URL). It carries the same search term rules as the
 * list route (3 to 100 characters, trimmed, no NUL; the server normalises it as docs/unified-inbox/02 §2.10 says) and the same
 * tab, channel, plain-date and cursor filters, in a strict object so an unknown or P1 filter is refused instead of ignored.
 */
export const inboxConversationSearchRequestSchema = z
  .strictObject({
    q: z
      .string()
      .trim()
      .min(INBOX_SEARCH_MIN_LENGTH)
      .max(INBOX_SEARCH_MAX_LENGTH)
      .refine((value) => !value.includes('\0')),
    limit: z
      .int()
      .min(1)
      .max(INBOX_CONVERSATION_PAGE_MAX_LIMIT)
      .default(INBOX_CONVERSATION_PAGE_DEFAULT_LIMIT),
    cursor: cursorSchema.max(INBOX_CURSOR_MAX_LENGTH).optional(),
    tab: z.enum(InboxTab).optional(),
    channelId: z.uuid().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((request) => !request.from || !request.to || request.from < request.to, {
    path: ['to'],
    message: 'The to date must be after the from date.',
  });
export type InboxConversationSearchRequest = z.input<typeof inboxConversationSearchRequestSchema>;
