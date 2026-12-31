import { z } from 'zod';

import {
  ACTION_REASONS,
  CONVERSATION_STATES,
  INBOX_CHANNEL_TYPES,
  MESSAGE_DIRECTIONS,
  MESSAGE_KINDS,
  MESSAGE_ORIGINS,
  DELIVERY_STATES,
  OUTBOUND_TEXT_MAX_LENGTH,
} from './inbox/constants';
import { WindowState, WorkspaceRole } from './enums';
import { PERMISSIONS } from './permissions';
import { workspaceBusinessDetailsSchema } from './workspaceDetails';

/** Unread and Needs Action badges are capped (docs/unified-inbox/02 §2.10). */
export const INBOX_COUNT_CAP = 100;

/** An opaque keyset page token (base64url); clients pass it back unchanged and never parse it. */
export const cursorSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9_-]+$/, 'Cursor must be base64url');
export type Cursor = z.infer<typeof cursorSchema>;

/** A workspace as the selector sees it: the caller's role and the timezone used for dates. */
export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  timezone: z.string().min(1),
  role: z.enum(WorkspaceRole),
});
export type Workspace = z.infer<typeof workspaceSchema>;

/** Longest workspace name and member display name accepted (matches the database checks). */
export const WORKSPACE_NAME_MAX_LENGTH = 120;

/** Reports whether a string is a timezone name the runtime knows, such as Asia/Kolkata. */
function isKnownTimezone(value: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The body of POST /api/workspaces: the business name, the business details and an optional timezone. */
export const createWorkspaceInputSchema = workspaceBusinessDetailsSchema.extend({
  name: z.string().trim().min(1, 'Enter a business name.').max(WORKSPACE_NAME_MAX_LENGTH),
  timezone: z.string().refine(isKnownTimezone, 'Choose a valid timezone.').optional(),
});
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceInputSchema>;
/** What a client sends before the server trims and normalizes it. */
export type CreateWorkspaceRequest = z.input<typeof createWorkspaceInputSchema>;

/** One entry of GET /api/workspaces: the workspace plus what the caller may do in it. */
export const workspaceListItemSchema = workspaceSchema.extend({
  permissions: z.array(z.enum(PERMISSIONS)),
});
export type WorkspaceListItem = z.infer<typeof workspaceListItemSchema>;

/** The body of GET /api/workspaces: the workspaces the caller belongs to, with what they may do in each. */
export const listWorkspacesResponseSchema = z.object({
  workspaces: z.array(workspaceListItemSchema),
});

/** The body of a successful POST /api/workspaces: 201 for a new workspace, 200 when a retried key replays one. */
export const createWorkspaceResponseSchema = z.object({ workspace: workspaceListItemSchema });

/** A workspace member as the member list shows it; no email or user id is exposed. */
export const workspaceMemberSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  role: z.enum(WorkspaceRole),
  joinedAt: z.iso.datetime(),
});
export type WorkspaceMember = z.infer<typeof workspaceMemberSchema>;

/** Tab counts for the inbox filters, with exact All and Resolved totals. */
const inboxCountSchema = z.number().int().min(0).max(INBOX_COUNT_CAP);
export const inboxCountsSchema = z.object({
  all: z.int().nonnegative(),
  unread: inboxCountSchema,
  needsAction: inboxCountSchema,
  resolved: z.int().nonnegative(),
  currentMemberId: z.uuid(),
});
export type InboxCounts = z.infer<typeof inboxCountsSchema>;

/** The messaging window of a conversation; expiresAt is the effective deadline, or null before any customer message. */
export const windowInfoSchema = z.object({
  state: z.enum(WindowState),
  expiresAt: z.iso.datetime().nullable(),
});
export type WindowInfo = z.infer<typeof windowInfoSchema>;

// Stubs: later tasks (API-02 to API-08, META-*) replace each one with its full field list. Only the id is certain today.
const stubSchema = z.object({ id: z.uuid() });

export const inboxConversationListItemSchema = stubSchema.extend({
  channelId: z.uuid(),
  channelType: z.enum(INBOX_CHANNEL_TYPES),
  contact: stubSchema.extend({
    displayName: z.string().nullable(),
    handle: z.string().nullable(),
    phone: z.string().nullable(),
  }),
  customer: stubSchema.extend({ displayName: z.string() }).nullable(),
  status: z.enum(CONVERSATION_STATES),
  needsAction: z.boolean(),
  needsActionReason: z.enum(ACTION_REASONS).nullable(),
  unreadCount: inboxCountSchema,
  sortAt: z.iso.datetime(),
  lastMessagePreview: z.string().nullable(),
  lastMessageKind: z.enum(MESSAGE_KINDS).nullable(),
  lastMessageDirection: z.enum(MESSAGE_DIRECTIONS).nullable(),
  version: z.int(),
});
export const inboxConversationDetailSchema = inboxConversationListItemSchema.extend({
  lastReadMessageId: z.uuid().nullable(),
  forcedUnread: z.boolean(),
  needsActionManual: z.boolean(),
  window: windowInfoSchema,
});
export const inboxMessageSchema = stubSchema.extend({
  conversationId: z.uuid(),
  version: z.int(),
  clientMessageId: z.uuid().nullable(),
  origin: z.enum(MESSAGE_ORIGINS),
  kind: z.enum(MESSAGE_KINDS),
  direction: z.enum(MESSAGE_DIRECTIONS),
  content: z.string(),
  contentTruncated: z.boolean(),
  isPrivate: z.boolean(),
  isDeleted: z.boolean(),
  senderMemberId: z.uuid().nullable(),
  providerCreatedAt: z.iso.datetime(),
  deliveryStatus: z.enum(DELIVERY_STATES).nullable(),
  deliveryError: z.object({ code: z.string() }).nullable(),
  retryEligible: z.boolean(),
  partialDelivery: z.boolean(),
  sendAbandoned: z.boolean(),
});
export const inboxMessageAttachmentSchema = stubSchema;
export const timelineItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), message: inboxMessageSchema }),
  z.object({
    kind: z.literal('event'),
    event: stubSchema.extend({
      eventType: z.string(),
      subjectType: z.string(),
      subjectId: z.uuid().nullable(),
      actorMemberId: z.uuid().nullable(),
      occurredAt: z.iso.datetime(),
    }),
  }),
]);
export const inboxChannelSchema = stubSchema;
/** Interim rule (Q-META-12): outbound text may not carry template-engine markers. */
const NO_TEMPLATE_MARKERS = (value: string) => !value.includes('{{') && !value.includes('{%');
const noteTextSchema = z
  .string()
  .max(OUTBOUND_TEXT_MAX_LENGTH)
  .refine((value) => value.trim().length > 0);
const outboundTextSchema = noteTextSchema.refine(NO_TEMPLATE_MARKERS);
const outboundTemplateSchema = z.strictObject({
  name: z.string().min(1).max(512),
  language: z.string().min(1).max(32),
  params: z.array(z.string().min(1).max(1024)).max(32).default([]),
});
/** Exactly one of `text` or `template`; media and attachments are not accepted yet. */
const outboundContentSchema = z.union([
  z.strictObject({ text: outboundTextSchema }),
  z.strictObject({ template: outboundTemplateSchema }),
]);
const sendEnvelope = { clientMessageId: z.uuid(), isPrivate: z.boolean().default(false) };
export const sendMessageInputSchema = z.union([
  // A private note stays in SellerDesk, so literal markers are allowed there; provider text is not.
  z
    .strictObject({ ...sendEnvelope, text: noteTextSchema })
    .refine((body) => body.isPrivate || NO_TEMPLATE_MARKERS(body.text), { path: ['text'] }),
  z.strictObject({
    ...sendEnvelope,
    // Notes are text only; a template always goes to the provider.
    isPrivate: z.literal(false).default(false),
    template: outboundTemplateSchema,
  }),
]);
/** Optional resupplied canonical request (same shape as the original send) plus the duplicate acknowledgement. */
export const retryMessageInputSchema = z.strictObject({
  content: outboundContentSchema.optional(),
  acknowledgeDuplicate: z.boolean().default(false),
});
const sendResultBase = stubSchema.extend({ conversationId: z.uuid() });
/**
 * The stored send as the sender sees it, told apart by `isPrivate` on every answer, replays included.
 * A private note never reaches a provider, so it has no delivery state and nothing to retry; a provider send
 * always has one. A client must read `isPrivate`, never infer a note from the HTTP status or a null state.
 */
export const sendMessageResultSchema = z.discriminatedUnion('isPrivate', [
  sendResultBase.extend({
    isPrivate: z.literal(true),
    deliveryStatus: z.null(),
    retryEligible: z.literal(false),
    partialDelivery: z.literal(false),
    sendAbandoned: z.literal(false),
  }),
  sendResultBase.extend({
    isPrivate: z.literal(false),
    deliveryStatus: z.enum(DELIVERY_STATES),
    retryEligible: z.boolean(),
    partialDelivery: z.boolean(),
    sendAbandoned: z.boolean(),
  }),
]);
export const channelConnectStartSchema = z.object({ attemptId: z.uuid() });
export const customerSummarySchema = stubSchema;
export const quickReplySchema = stubSchema;
export const whatsAppTemplateSchema = stubSchema;
export const attachmentUploadSchema = stubSchema;
export const attachmentSignedUrlSchema = stubSchema;

export type InboxConversationListItem = z.infer<typeof inboxConversationListItemSchema>;
export type InboxConversationDetail = z.infer<typeof inboxConversationDetailSchema>;
export type InboxMessage = z.infer<typeof inboxMessageSchema>;
export type InboxMessageAttachment = z.infer<typeof inboxMessageAttachmentSchema>;
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export type InboxChannel = z.infer<typeof inboxChannelSchema>;
export type SendMessageInput = z.infer<typeof sendMessageInputSchema>;
export type RetryMessageInput = z.infer<typeof retryMessageInputSchema>;
export type SendMessageResult = z.infer<typeof sendMessageResultSchema>;
export type ChannelConnectStart = z.infer<typeof channelConnectStartSchema>;
export type CustomerSummary = z.infer<typeof customerSummarySchema>;
export type QuickReply = z.infer<typeof quickReplySchema>;
export type WhatsAppTemplate = z.infer<typeof whatsAppTemplateSchema>;
export type AttachmentUpload = z.infer<typeof attachmentUploadSchema>;
export type AttachmentSignedUrl = z.infer<typeof attachmentSignedUrlSchema>;
