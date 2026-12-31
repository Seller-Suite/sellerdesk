import * as domain from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  pgTable,
  pgSequence,
  uuid,
  text,
  boolean,
  bigint,
  integer,
  timestamp,
  jsonb,
  foreignKey,
  unique,
  uniqueIndex,
  index,
  check,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { workspaces, workspaceMembers } from './workspaces';
import { inList } from './utils';
export const inboxItemSeq = pgSequence('inbox_item_seq');
export const inboxChannels = pgTable(
  'inbox_channels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    type: text('type', { enum: domain.INBOX_CHANNEL_TYPES }).notNull(),
    providerIdentityRef: text('provider_identity_ref').notNull(),
    wabaId: text('waba_id'),
    isCoexistence: boolean('is_coexistence').notNull().default(false),
    displayName: text('display_name').notNull(),
    handle: text('handle'),
    status: text('status', { enum: domain.CHANNEL_STATES }).notNull().default('connecting'),
    statusReason: text('status_reason'),
    qualityRating: text('quality_rating'),
    connectedAt: timestamp('connected_at', { withTimezone: true, precision: 3 }),
    lastHealthAt: timestamp('last_health_at', { withTimezone: true, precision: 3 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    check('inbox_channels_type_valid', inList('type', domain.INBOX_CHANNEL_TYPES)),
    check('inbox_channels_status_valid', inList('status', domain.CHANNEL_STATES)),
    unique('inbox_channels_key_0').on(t.workspaceId, t.id),
    unique('inbox_channels_key_1').on(t.type, t.providerIdentityRef),
    check('inbox_channels_rule_0', sql`not is_coexistence or type='whatsapp'`),
    check('inbox_channels_rule_1', sql`char_length(display_name) between 1 and 120`),
    check('inbox_channels_rule_2', sql`char_length(status_reason)<=200`),
    index('inbox_channels_idx_0').on(t.workspaceId, t.status),
  ]
).enableRLS();
export const inboxChannelCredentials = pgTable(
  'inbox_channel_credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    accessTokenEnc: text('access_token_enc').notNull(),
    keyId: text('key_id').notNull(),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true, precision: 3 }),
    refreshedAt: timestamp('refreshed_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_channel_credentials_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }).onDelete('cascade'),
    unique('inbox_channel_credentials_key_0').on(t.channelId),
  ]
).enableRLS();
export const whatsappTemplates = pgTable(
  'whatsapp_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    name: text('name').notNull(),
    language: text('language').notNull(),
    status: text('status', { enum: domain.TEMPLATE_STATES }).notNull(),
    category: text('category'),
    components: jsonb('components').notNull().default([]),
    metaTemplateId: text('meta_template_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'whatsapp_templates_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }).onDelete('cascade'),
    check('whatsapp_templates_status_valid', inList('status', domain.TEMPLATE_STATES)),
    unique('whatsapp_templates_key_0').on(t.workspaceId, t.channelId, t.name, t.language),
    check('whatsapp_templates_rule_0', sql`char_length(name) between 1 and 512`),
  ]
).enableRLS();
export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    displayName: text('display_name').notNull(),
    phoneE164: text('phone_e164'),
    email: text('email'),
    locationLabel: text('location_label'),
    erasedAt: timestamp('erased_at', { withTimezone: true, precision: 3 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    unique('customers_key_0').on(t.workspaceId, t.id),
    check('customers_rule_0', sql`phone_e164 ~ '^[+][1-9][0-9]{6,14}$'`),
    check('customers_rule_1', sql`char_length(display_name) between 1 and 120`),
    check('customers_rule_2', sql`email=lower(email)`),
    uniqueIndex('customers_idx_0')
      .on(t.workspaceId, t.phoneE164)
      .where(sql`phone_e164 is not null`),
  ]
).enableRLS();
export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    unique('tags_key_0').on(t.workspaceId, t.id),
    unique('tags_key_1').on(t.workspaceId, t.nameKey),
    check('tags_rule_0', sql`char_length(name) between 1 and 40`),
  ]
).enableRLS();
export const customerTags = pgTable(
  'customer_tags',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    customerId: uuid('customer_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    createdByMemberId: uuid('created_by_member_id'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'customer_tags_customer_id_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'customer_tags_tag_id_fk',
      columns: [t.workspaceId, t.tagId],
      foreignColumns: [tags.workspaceId, tags.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'customer_tags_created_by_member_id_fk',
      columns: [t.workspaceId, t.createdByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    primaryKey({ columns: [t.customerId, t.tagId] }),
    index('customer_tags_idx_0').on(t.workspaceId, t.tagId),
  ]
).enableRLS();
export const customerNotes = pgTable(
  'customer_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    customerId: uuid('customer_id').notNull(),
    authorMemberId: uuid('author_member_id').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'customer_notes_customer_id_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'customer_notes_author_member_id_fk',
      columns: [t.workspaceId, t.authorMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check('customer_notes_rule_0', sql`char_length(body) between 1 and 4000`),
    index('customer_notes_idx_0').on(t.workspaceId, t.customerId, t.createdAt.desc(), t.id.desc()),
  ]
).enableRLS();
export const inboxContacts = pgTable(
  'inbox_contacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    identityRef: text('identity_ref').notNull(),
    phoneE164: text('phone_e164'),
    identityReviewPending: boolean('identity_review_pending').notNull().default(false),
    displayName: text('display_name'),
    handle: text('handle'),
    profileState: text('profile_state', { enum: domain.PROFILE_STATES })
      .notNull()
      .default('unknown'),
    profileAttempts: integer('profile_attempts').notNull().default(0),
    profileNextAttemptAt: timestamp('profile_next_attempt_at', {
      withTimezone: true,
      precision: 3,
    }),
    customerId: uuid('customer_id'),
    customerLinkMethod: text('customer_link_method', { enum: domain.LINK_METHODS }),
    customerLinkedByMemberId: uuid('customer_linked_by_member_id'),
    customerLinkedAt: timestamp('customer_linked_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_contacts_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }),
    check('inbox_contacts_profile_state_valid', inList('profile_state', domain.PROFILE_STATES)),
    foreignKey({
      name: 'inbox_contacts_customer_id_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }),
    check(
      'inbox_contacts_customer_link_method_valid',
      inList('customer_link_method', domain.LINK_METHODS)
    ),
    foreignKey({
      name: 'inbox_contacts_customer_linked_by_member_id_fk',
      columns: [t.workspaceId, t.customerLinkedByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('inbox_contacts_key_0').on(t.workspaceId, t.id),
    unique('inbox_contacts_key_1').on(t.workspaceId, t.channelId, t.id),
    unique('inbox_contacts_key_2').on(t.workspaceId, t.channelId, t.identityRef),
    check('inbox_contacts_rule_0', sql`phone_e164 ~ '^[+][1-9][0-9]{6,14}$'`),
    check('inbox_contacts_rule_1', sql`char_length(display_name)<=120`),
    check(
      'inbox_contacts_rule_2',
      sql`customer_id is null or (customer_link_method is not null and customer_linked_at is not null)`
    ),
    index('inbox_contacts_idx_0')
      .on(t.workspaceId, t.customerId)
      .where(sql`customer_id is not null`),
    index('inbox_contacts_idx_1')
      .on(t.workspaceId, t.phoneE164)
      .where(sql`phone_e164 is not null`),
    index('inbox_contacts_idx_2')
      .on(t.profileNextAttemptAt)
      .where(sql`profile_state='unknown'`),
  ]
).enableRLS();
export const inboxContactAliases = pgTable(
  'inbox_contact_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    aliasRef: text('alias_ref').notNull(),
    aliasKind: text('alias_kind', { enum: domain.ALIAS_KINDS }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_contact_aliases_contact_id_fk',
      columns: [t.workspaceId, t.channelId, t.contactId],
      foreignColumns: [inboxContacts.workspaceId, inboxContacts.channelId, inboxContacts.id],
    }).onDelete('cascade'),
    check('inbox_contact_aliases_alias_kind_valid', inList('alias_kind', domain.ALIAS_KINDS)),
    unique('inbox_contact_aliases_key_0').on(t.workspaceId, t.channelId, t.aliasRef),
  ]
).enableRLS();
export const inboxConversations = pgTable(
  'inbox_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    status: text('status', { enum: domain.CONVERSATION_STATES }).notNull().default('open'),
    snoozedUntil: timestamp('snoozed_until', { withTimezone: true, precision: 3 }),
    priority: text('priority', { enum: domain.CONVERSATION_PRIORITIES }),
    assigneeMemberId: uuid('assignee_member_id'),
    assignmentRevision: integer('assignment_revision').notNull().default(0),
    labels: text('labels').array().notNull().default([]),
    sortAt: timestamp('sort_at', { withTimezone: true, precision: 3 }).notNull(),
    lastIncomingAt: timestamp('last_incoming_at', { withTimezone: true, precision: 3 }),
    lastIncomingSeq: bigint('last_incoming_seq', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    lastHumanReplySeq: bigint('last_human_reply_seq', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    needsActionClearedThroughSeq: bigint('needs_action_cleared_through_seq', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    needsActionAuto: boolean('needs_action_auto').notNull().default(false),
    needsActionManual: boolean('needs_action_manual').notNull().default(false),
    needsAction: boolean('needs_action').notNull().default(false),
    needsActionReason: text('needs_action_reason', { enum: domain.ACTION_REASONS }),
    lastMessageKind: text('last_message_kind', { enum: domain.MESSAGE_KINDS }),
    lastMessageDirection: text('last_message_direction', { enum: domain.MESSAGE_DIRECTIONS }),
    lastMessagePreview: text('last_message_preview'),
    searchText: text('search_text').notNull().default(''),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_conversations_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    })
      .onDelete('cascade')
      .onDelete('cascade'),
    foreignKey({
      name: 'inbox_conversations_contact_id_fk',
      columns: [t.workspaceId, t.channelId, t.contactId],
      foreignColumns: [inboxContacts.workspaceId, inboxContacts.channelId, inboxContacts.id],
    }),
    check('inbox_conversations_status_valid', inList('status', domain.CONVERSATION_STATES)),
    check('inbox_conversations_priority_valid', inList('priority', domain.CONVERSATION_PRIORITIES)),
    check('inbox_conversations_assignment_revision_valid', sql`assignment_revision>=0`),
    foreignKey({
      name: 'inbox_conversations_assignee_member_id_fk',
      columns: [t.workspaceId, t.assigneeMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check(
      'inbox_conversations_needs_action_reason_valid',
      inList('needs_action_reason', domain.ACTION_REASONS)
    ),
    check(
      'inbox_conversations_last_message_kind_valid',
      inList('last_message_kind', domain.MESSAGE_KINDS)
    ),
    check(
      'inbox_conversations_last_message_direction_valid',
      inList('last_message_direction', domain.MESSAGE_DIRECTIONS)
    ),
    unique('inbox_conversations_key_0').on(t.workspaceId, t.id),
    unique('inbox_conversations_key_1').on(t.workspaceId, t.channelId, t.id),
    unique('inbox_conversations_key_2').on(t.workspaceId, t.channelId, t.contactId),
    check(
      'inbox_conversations_rule_0',
      sql`needs_action=((needs_action_auto or needs_action_manual) and status in ('open','pending'))`
    ),
    check('inbox_conversations_rule_1', sql`needs_action_reason is null or needs_action`),
    check('inbox_conversations_rule_2', sql`char_length(last_message_preview)<=120`),
    check('inbox_conversations_rule_3', sql`char_length(search_text)<=600`),
    index('inbox_conversations_idx_0').on(t.workspaceId, t.sortAt.desc(), t.id.desc()),
    index('inbox_conversations_idx_1').on(t.workspaceId, t.status, t.sortAt.desc(), t.id.desc()),
    index('inbox_conversations_idx_2')
      .on(t.workspaceId, t.sortAt.desc(), t.id.desc())
      .where(sql`needs_action`),
    index('inbox_conversations_idx_3').on(t.workspaceId, t.channelId, t.sortAt.desc(), t.id.desc()),
    index('inbox_conversations_idx_4').on(
      t.workspaceId,
      t.assigneeMemberId,
      t.sortAt.desc(),
      t.id.desc()
    ),
    index('inbox_conversations_idx_5').on(t.workspaceId, t.lastIncomingAt),
    index('inbox_conversations_idx_6').on(t.workspaceId, t.contactId),
  ]
).enableRLS();
export const inboxMessages = pgTable(
  'inbox_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    seq: bigint('seq', { mode: 'bigint' }).notNull(),
    providerMessageId: text('provider_message_id'),
    providerPartIndex: integer('provider_part_index').notNull().default(0),
    direction: text('direction', { enum: domain.MESSAGE_DIRECTIONS }).notNull(),
    origin: text('origin', { enum: domain.MESSAGE_ORIGINS }).notNull(),
    kind: text('kind', { enum: domain.MESSAGE_KINDS }).notNull(),
    isPrivate: boolean('is_private').notNull().default(false),
    isDeleted: boolean('is_deleted').notNull().default(false),
    deliveryStatus: text('delivery_status', { enum: domain.DELIVERY_STATES }),
    providerErrorCode: text('provider_error_code'),
    senderMemberId: uuid('sender_member_id'),
    clientMessageId: uuid('client_message_id'),
    requestHash: text('request_hash'),
    partialDelivery: boolean('partial_delivery').notNull().default(false),
    sendAbandoned: boolean('send_abandoned').notNull().default(false),
    replayExpiresAt: timestamp('replay_expires_at', { withTimezone: true, precision: 3 }),
    content: text('content').notNull().default(''),
    contentTruncated: boolean('content_truncated').notNull().default(false),
    providerCreatedAt: timestamp('provider_created_at', {
      withTimezone: true,
      precision: 3,
    }).notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_messages_conversation_id_fk',
      columns: [t.workspaceId, t.channelId, t.conversationId],
      foreignColumns: [
        inboxConversations.workspaceId,
        inboxConversations.channelId,
        inboxConversations.id,
      ],
    }).onDelete('cascade'),
    check('inbox_messages_direction_valid', inList('direction', domain.MESSAGE_DIRECTIONS)),
    check('inbox_messages_origin_valid', inList('origin', domain.MESSAGE_ORIGINS)),
    check('inbox_messages_kind_valid', inList('kind', domain.MESSAGE_KINDS)),
    check(
      'inbox_messages_delivery_status_valid',
      inList('delivery_status', domain.DELIVERY_STATES)
    ),
    foreignKey({
      name: 'inbox_messages_sender_member_id_fk',
      columns: [t.workspaceId, t.senderMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('inbox_messages_key_0').on(t.workspaceId, t.id),
    unique('inbox_messages_key_1').on(t.seq),
    check('inbox_messages_rule_0', sql`provider_part_index>=0`),
    check('inbox_messages_rule_1', sql`(direction='incoming')=(origin='customer')`),
    check('inbox_messages_rule_2', sql`not is_private or origin='seller'`),
    check(
      'inbox_messages_rule_3',
      sql`(origin='seller' and not is_private)=(delivery_status is not null)`
    ),
    check('inbox_messages_rule_4', sql`not is_deleted or content=''`),
    check('inbox_messages_rule_5', sql`char_length(content)<=10000`),
    check('inbox_messages_rule_6', sql`(client_message_id is null)=(request_hash is null)`),
    check('inbox_messages_rule_7', sql`char_length(provider_error_code)<=64`),
    uniqueIndex('inbox_messages_idx_0')
      .on(t.workspaceId, t.channelId, t.providerMessageId, t.providerPartIndex)
      .where(sql`provider_message_id is not null`),
    uniqueIndex('inbox_messages_idx_1')
      .on(t.workspaceId, t.clientMessageId)
      .where(sql`client_message_id is not null`),
    index('inbox_messages_idx_2').on(t.conversationId, t.seq.desc()),
    index('inbox_messages_idx_3')
      .on(t.conversationId, t.seq.desc())
      .where(sql`not is_private`),
    index('inbox_messages_idx_4')
      .on(t.conversationId, t.seq)
      .where(sql`direction='incoming'`),
    index('inbox_messages_idx_5')
      .on(t.replayExpiresAt)
      .where(sql`replay_expires_at is not null`),
  ]
).enableRLS();
export const inboxMessageAttachments = pgTable(
  'inbox_message_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    messageId: uuid('message_id').notNull(),
    kind: text('kind', { enum: domain.ATTACHMENT_KINDS }).notNull(),
    contentType: text('content_type'),
    fileName: text('file_name'),
    byteSize: bigint('byte_size', { mode: 'bigint' }),
    providerMediaId: text('provider_media_id'),
    storagePath: text('storage_path'),
    copyStatus: text('copy_status', { enum: domain.COPY_STATES }).notNull().default('pending'),
    copyAttempts: integer('copy_attempts').notNull().default(0),
    copyNextAttemptAt: timestamp('copy_next_attempt_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    copyLockedUntil: timestamp('copy_locked_until', { withTimezone: true, precision: 3 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_message_attachments_message_id_fk',
      columns: [t.workspaceId, t.messageId],
      foreignColumns: [inboxMessages.workspaceId, inboxMessages.id],
    }).onDelete('cascade'),
    check('inbox_message_attachments_kind_valid', inList('kind', domain.ATTACHMENT_KINDS)),
    check('inbox_message_attachments_copy_status_valid', inList('copy_status', domain.COPY_STATES)),
    unique('inbox_message_attachments_key_0').on(t.storagePath),
    check('inbox_message_attachments_rule_0', sql`byte_size>=0`),
    check('inbox_message_attachments_rule_1', sql`char_length(file_name)<=255`),
    check(
      'inbox_message_attachments_rule_2',
      sql`copy_status<>'copied' or storage_path is not null`
    ),
    index('inbox_message_attachments_idx_0').on(t.workspaceId, t.messageId),
    index('inbox_message_attachments_idx_1')
      .on(t.copyNextAttemptAt)
      .where(sql`copy_status in ('pending','failed')`),
  ]
).enableRLS();
export const inboxConversationReads = pgTable(
  'inbox_conversation_reads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    memberId: uuid('member_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    lastReadSeq: bigint('last_read_seq', { mode: 'bigint' }).notNull(),
    lastReadAt: timestamp('last_read_at', { withTimezone: true, precision: 3 }),
    forcedUnread: boolean('forced_unread').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_conversation_reads_member_id_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    foreignKey({
      name: 'inbox_conversation_reads_conversation_id_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    unique('inbox_conversation_reads_key_0').on(t.workspaceId, t.memberId, t.conversationId),
    check('inbox_conversation_reads_rule_0', sql`last_read_seq>=0`),
    index('inbox_conversation_reads_idx_0')
      .on(t.workspaceId, t.memberId)
      .where(sql`forced_unread`),
  ]
).enableRLS();
export const conversationTimelineEvents = pgTable(
  'conversation_timeline_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    conversationId: uuid('conversation_id').notNull(),
    seq: bigint('seq', { mode: 'bigint' }).notNull(),
    eventType: text('event_type').notNull(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id'),
    summary: jsonb('summary').notNull().default({}),
    sourceKey: text('source_key').notNull(),
    actorMemberId: uuid('actor_member_id'),
    occurredAt: timestamp('occurred_at', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'conversation_timeline_events_conversation_id_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'conversation_timeline_events_actor_member_id_fk',
      columns: [t.workspaceId, t.actorMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('conversation_timeline_events_key_0').on(t.conversationId, t.seq),
    unique('conversation_timeline_events_key_1').on(t.workspaceId, t.sourceKey),
    check('conversation_timeline_events_rule_0', sql`event_type='order_draft_created'`),
  ]
).enableRLS();
export const quickReplies = pgTable(
  'quick_replies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    shortcut: text('shortcut').notNull(),
    body: text('body').notNull(),
    createdByMemberId: uuid('created_by_member_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'quick_replies_created_by_member_id_fk',
      columns: [t.workspaceId, t.createdByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    unique('quick_replies_key_0').on(t.workspaceId, t.shortcut),
    check('quick_replies_rule_0', sql`shortcut ~ '^[a-z0-9_-]{1,40}$'`),
    check('quick_replies_rule_1', sql`char_length(body) between 1 and 4000`),
  ]
).enableRLS();
export const inboxWebhookEvents = pgTable(
  'inbox_webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    source: text('source', { enum: domain.INBOX_CHANNEL_TYPES }).notNull(),
    eventType: text('event_type', { enum: domain.WEBHOOK_KINDS }).notNull(),
    providerEventRef: text('provider_event_ref').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadRedacted: jsonb('payload_redacted'),
    status: text('status', { enum: domain.RECEIPT_STATES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true, precision: 3 }),
    lastErrorCode: text('last_error_code'),
    receivedAt: timestamp('received_at', { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_webhook_events_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }).onDelete('cascade'),
    check('inbox_webhook_events_source_valid', inList('source', domain.INBOX_CHANNEL_TYPES)),
    check('inbox_webhook_events_event_type_valid', inList('event_type', domain.WEBHOOK_KINDS)),
    check('inbox_webhook_events_status_valid', inList('status', domain.RECEIPT_STATES)),
    unique('inbox_webhook_events_key_0').on(t.workspaceId, t.idempotencyKey),
    check('inbox_webhook_events_rule_0', sql`attempts>=0`),
    check('inbox_webhook_events_rule_1', sql`status<>'done' or processed_at is not null`),
    check('inbox_webhook_events_rule_2', sql`octet_length(payload_redacted::text)<=65536`),
    check('inbox_webhook_events_rule_3', sql`char_length(last_error_code)<=64`),
    index('inbox_webhook_events_idx_0')
      .on(t.nextAttemptAt, t.id)
      .where(sql`status in ('pending','failed')`),
    index('inbox_webhook_events_idx_1')
      .on(t.lockedUntil)
      .where(sql`status='processing'`),
    index('inbox_webhook_events_idx_2')
      .on(t.processedAt)
      .where(sql`status='done'`),
  ]
).enableRLS();
export const inboxOutbox = pgTable(
  'inbox_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    conversationId: uuid('conversation_id').notNull(),
    inboxMessageId: uuid('inbox_message_id').notNull(),
    memberId: uuid('member_id').notNull(),
    clientMessageId: uuid('client_message_id').notNull(),
    kind: text('kind', { enum: domain.SEND_KINDS }).notNull(),
    requestPayload: jsonb('request_payload'),
    status: text('status', { enum: domain.OUTBOX_STATES }).notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true, precision: 3 }),
    lastErrorCode: text('last_error_code'),
    providerMessageId: text('provider_message_id'),
    sentAt: timestamp('sent_at', { withTimezone: true, precision: 3 }),
    partsAccepted: integer('parts_accepted').notNull().default(0),
    partsTotal: integer('parts_total'),
    retryBlocked: boolean('retry_blocked').notNull().default(false),
    // Template identity survives the payload being cleared; parameters are never kept outside it.
    templateName: text('template_name'),
    templateLanguage: text('template_language'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_outbox_conversation_id_fk',
      columns: [t.workspaceId, t.conversationId],
      foreignColumns: [inboxConversations.workspaceId, inboxConversations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'inbox_outbox_inbox_message_id_fk',
      columns: [t.workspaceId, t.inboxMessageId],
      foreignColumns: [inboxMessages.workspaceId, inboxMessages.id],
    }),
    foreignKey({
      name: 'inbox_outbox_member_id_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check('inbox_outbox_kind_valid', inList('kind', domain.SEND_KINDS)),
    check('inbox_outbox_status_valid', inList('status', domain.OUTBOX_STATES)),
    unique('inbox_outbox_key_0').on(t.workspaceId, t.inboxMessageId),
    unique('inbox_outbox_key_1').on(t.workspaceId, t.clientMessageId),
    check(
      'inbox_outbox_rule_0',
      sql`status<>'sent' or (provider_message_id is not null and request_payload is null)`
    ),
    check(
      'inbox_outbox_rule_1',
      sql`parts_accepted>=0 and (parts_total is null or parts_total>=parts_accepted)`
    ),
    check('inbox_outbox_rule_2', sql`attempts>=0`),
    check(
      'inbox_outbox_rule_3',
      sql`(template_name is null and template_language is null) or (kind='template' and template_name is not null and template_language is not null and char_length(template_name)<=512 and char_length(template_language)<=32)`
    ),
    index('inbox_outbox_idx_0')
      .on(t.createdAt, t.id)
      .where(sql`status='pending'`),
    index('inbox_outbox_idx_1')
      .on(t.lockedUntil)
      .where(sql`status='sending'`),
  ]
).enableRLS();
export const inboxSendAttempts = pgTable(
  'inbox_send_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    channelId: uuid('channel_id').notNull(),
    messageId: uuid('message_id').notNull(),
    attempt: integer('attempt').notNull(),
    providerMessageId: text('provider_message_id').notNull(),
    status: text('status').notNull().default('sent'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_send_attempts_channel_id_fk',
      columns: [t.workspaceId, t.channelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'inbox_send_attempts_message_id_fk',
      columns: [t.workspaceId, t.messageId],
      foreignColumns: [inboxMessages.workspaceId, inboxMessages.id],
    }).onDelete('cascade'),
    check('inbox_send_attempts_status_valid', sql`status in ('sent','delivered','read','failed')`),
    check('inbox_send_attempts_rule_0', sql`attempt>=0`),
    unique('inbox_send_attempts_key_0').on(t.workspaceId, t.channelId, t.providerMessageId),
    index('inbox_send_attempts_idx_0').on(t.workspaceId, t.messageId, t.attempt),
  ]
).enableRLS();
export const inboxConnectAttempts = pgTable(
  'inbox_connect_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    memberId: uuid('member_id').notNull(),
    // The signed-in user who started the attempt; null for rows written before it was recorded, which never authorize a completion.
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    channelType: text('channel_type', { enum: domain.INBOX_CHANNEL_TYPES }).notNull(),
    reconnectChannelId: uuid('reconnect_channel_id'),
    ticketHash: text('ticket_hash').notNull(),
    returnTarget: text('return_target', { enum: domain.RETURN_TARGETS }).notNull(),
    status: text('status', { enum: domain.CONNECT_STATES }).notNull().default('open'),
    failureReason: text('failure_reason'),
    expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true, precision: 3 }),
    resultChannelId: uuid('result_channel_id'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_connect_attempts_member_id_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check(
      'inbox_connect_attempts_channel_type_valid',
      inList('channel_type', domain.INBOX_CHANNEL_TYPES)
    ),
    foreignKey({
      name: 'inbox_connect_attempts_reconnect_channel_id_fk',
      columns: [t.workspaceId, t.reconnectChannelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }),
    check(
      'inbox_connect_attempts_return_target_valid',
      inList('return_target', domain.RETURN_TARGETS)
    ),
    check('inbox_connect_attempts_status_valid', inList('status', domain.CONNECT_STATES)),
    foreignKey({
      name: 'inbox_connect_attempts_result_channel_id_fk',
      columns: [t.workspaceId, t.resultChannelId],
      foreignColumns: [inboxChannels.workspaceId, inboxChannels.id],
    }),
    unique('inbox_connect_attempts_key_0').on(t.ticketHash),
    index('inbox_connect_attempts_idx_0')
      .on(t.expiresAt)
      .where(sql`status in ('open','calling_provider','unknown')`),
  ]
).enableRLS();
export const inboxAttachmentUploads = pgTable(
  'inbox_attachment_uploads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    memberId: uuid('member_id').notNull(),
    kind: text('kind', { enum: domain.ATTACHMENT_KINDS }).notNull(),
    declaredContentType: text('declared_content_type').notNull(),
    declaredByteSize: bigint('declared_byte_size', { mode: 'bigint' }).notNull(),
    storagePath: text('storage_path').notNull(),
    status: text('status', { enum: domain.UPLOAD_STATES }).notNull().default('pending'),
    consumedMessageId: uuid('consumed_message_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true, precision: 3 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'inbox_attachment_uploads_member_id_fk',
      columns: [t.workspaceId, t.memberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check('inbox_attachment_uploads_kind_valid', inList('kind', domain.ATTACHMENT_KINDS)),
    check('inbox_attachment_uploads_status_valid', inList('status', domain.UPLOAD_STATES)),
    foreignKey({
      name: 'inbox_attachment_uploads_consumed_message_id_fk',
      columns: [t.workspaceId, t.consumedMessageId],
      foreignColumns: [inboxMessages.workspaceId, inboxMessages.id],
    }),
    unique('inbox_attachment_uploads_key_0').on(t.storagePath),
    check('inbox_attachment_uploads_rule_0', sql`declared_byte_size>0`),
    index('inbox_attachment_uploads_idx_0')
      .on(t.expiresAt)
      .where(sql`status in ('pending','validated','rejected')`),
  ]
).enableRLS();
export const inboxErasureRequests = pgTable(
  'inbox_erasure_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    kind: text('kind', { enum: domain.ERASURE_KINDS }).notNull(),
    customerId: uuid('customer_id'),
    status: text('status', { enum: domain.ERASURE_STATES }).notNull(),
    steps: jsonb('steps').notNull().default({}),
    requestedByMemberId: uuid('requested_by_member_id').notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    check('inbox_erasure_requests_kind_valid', inList('kind', domain.ERASURE_KINDS)),
    foreignKey({
      name: 'inbox_erasure_requests_customer_id_fk',
      columns: [t.workspaceId, t.customerId],
      foreignColumns: [customers.workspaceId, customers.id],
    }),
    check('inbox_erasure_requests_status_valid', inList('status', domain.ERASURE_STATES)),
    foreignKey({
      name: 'inbox_erasure_requests_requested_by_member_id_fk',
      columns: [t.workspaceId, t.requestedByMemberId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.id],
    }),
    check('inbox_erasure_requests_rule_0', sql`kind<>'customer' or customer_id is not null`),
    uniqueIndex('inbox_erasure_requests_idx_0')
      .on(t.workspaceId, t.customerId)
      .where(sql`status in ('requested','in_progress')`),
  ]
).enableRLS();
