CREATE SEQUENCE "public"."inbox_item_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "conversation_timeline_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"event_type" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_key" text NOT NULL,
	"actor_member_id" uuid,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_timeline_events_key_0" UNIQUE("conversation_id","seq"),
	CONSTRAINT "conversation_timeline_events_key_1" UNIQUE("workspace_id","source_key"),
	CONSTRAINT "conversation_timeline_events_rule_0" CHECK (event_type='order_draft_created')
);
--> statement-breakpoint
ALTER TABLE "conversation_timeline_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"author_member_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_notes_rule_0" CHECK (char_length(body) between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "customer_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customer_tags" (
	"workspace_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"created_by_member_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_tags_customer_id_tag_id_pk" PRIMARY KEY("customer_id","tag_id")
);
--> statement-breakpoint
ALTER TABLE "customer_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"phone_e164" text,
	"email" text,
	"location_label" text,
	"erased_at" timestamp (3) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "customers_rule_0" CHECK (phone_e164 ~ '^[+][1-9][0-9]{6,14}$'),
	CONSTRAINT "customers_rule_1" CHECK (char_length(display_name) between 1 and 120),
	CONSTRAINT "customers_rule_2" CHECK (email=lower(email))
);
--> statement-breakpoint
ALTER TABLE "customers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_attachment_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"declared_content_type" text NOT NULL,
	"declared_byte_size" bigint NOT NULL,
	"storage_path" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"consumed_message_id" uuid,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_attachment_uploads_key_0" UNIQUE("storage_path"),
	CONSTRAINT "inbox_attachment_uploads_kind_valid" CHECK ("kind" in ('image', 'video', 'audio', 'file', 'location', 'contact', 'sticker', 'story', 'share', 'unsupported')),
	CONSTRAINT "inbox_attachment_uploads_status_valid" CHECK ("status" in ('pending', 'validated', 'rejected', 'consumed')),
	CONSTRAINT "inbox_attachment_uploads_rule_0" CHECK (declared_byte_size>0)
);
--> statement-breakpoint
ALTER TABLE "inbox_attachment_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_channel_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"access_token_enc" text NOT NULL,
	"key_id" text NOT NULL,
	"token_expires_at" timestamp (3) with time zone,
	"refreshed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_channel_credentials_key_0" UNIQUE("channel_id")
);
--> statement-breakpoint
ALTER TABLE "inbox_channel_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type" text NOT NULL,
	"provider_identity_ref" text NOT NULL,
	"waba_id" text,
	"is_coexistence" boolean DEFAULT false NOT NULL,
	"display_name" text NOT NULL,
	"handle" text,
	"status" text DEFAULT 'connecting' NOT NULL,
	"status_reason" text,
	"quality_rating" text,
	"connected_at" timestamp (3) with time zone,
	"last_health_at" timestamp (3) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_channels_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "inbox_channels_key_1" UNIQUE("type","provider_identity_ref"),
	CONSTRAINT "inbox_channels_type_valid" CHECK ("type" in ('whatsapp', 'instagram')),
	CONSTRAINT "inbox_channels_status_valid" CHECK ("status" in ('connecting', 'connected', 'reauthorization_required', 'disconnected', 'error')),
	CONSTRAINT "inbox_channels_rule_0" CHECK (not is_coexistence or type='whatsapp'),
	CONSTRAINT "inbox_channels_rule_1" CHECK (char_length(display_name) between 1 and 120),
	CONSTRAINT "inbox_channels_rule_2" CHECK (char_length(status_reason)<=200)
);
--> statement-breakpoint
ALTER TABLE "inbox_channels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_connect_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"channel_type" text NOT NULL,
	"reconnect_channel_id" uuid,
	"ticket_hash" text NOT NULL,
	"return_target" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"failure_reason" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	"result_channel_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_connect_attempts_key_0" UNIQUE("ticket_hash"),
	CONSTRAINT "inbox_connect_attempts_channel_type_valid" CHECK ("channel_type" in ('whatsapp', 'instagram')),
	CONSTRAINT "inbox_connect_attempts_return_target_valid" CHECK ("return_target" in ('web', 'native')),
	CONSTRAINT "inbox_connect_attempts_status_valid" CHECK ("status" in ('open', 'calling_provider', 'unknown', 'completed', 'failed', 'cancelled', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "inbox_connect_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_contact_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"alias_ref" text NOT NULL,
	"alias_kind" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_contact_aliases_key_0" UNIQUE("workspace_id","channel_id","alias_ref"),
	CONSTRAINT "inbox_contact_aliases_alias_kind_valid" CHECK ("alias_kind" in ('bsuid', 'parent_bsuid'))
);
--> statement-breakpoint
ALTER TABLE "inbox_contact_aliases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"identity_ref" text NOT NULL,
	"phone_e164" text,
	"identity_review_pending" boolean DEFAULT false NOT NULL,
	"display_name" text,
	"handle" text,
	"profile_state" text DEFAULT 'unknown' NOT NULL,
	"profile_attempts" integer DEFAULT 0 NOT NULL,
	"profile_next_attempt_at" timestamp (3) with time zone,
	"customer_id" uuid,
	"customer_link_method" text,
	"customer_linked_by_member_id" uuid,
	"customer_linked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_contacts_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "inbox_contacts_key_1" UNIQUE("workspace_id","channel_id","id"),
	CONSTRAINT "inbox_contacts_key_2" UNIQUE("workspace_id","channel_id","identity_ref"),
	CONSTRAINT "inbox_contacts_profile_state_valid" CHECK ("profile_state" in ('unknown', 'resolved', 'unavailable')),
	CONSTRAINT "inbox_contacts_customer_link_method_valid" CHECK ("customer_link_method" in ('explicit', 'reliable_identifier')),
	CONSTRAINT "inbox_contacts_rule_0" CHECK (phone_e164 ~ '^[+][1-9][0-9]{6,14}$'),
	CONSTRAINT "inbox_contacts_rule_1" CHECK (char_length(display_name)<=120),
	CONSTRAINT "inbox_contacts_rule_2" CHECK (customer_id is null or (customer_link_method is not null and customer_linked_at is not null))
);
--> statement-breakpoint
ALTER TABLE "inbox_contacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_conversation_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"last_read_seq" bigint NOT NULL,
	"last_read_at" timestamp (3) with time zone,
	"forced_unread" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_conversation_reads_key_0" UNIQUE("workspace_id","member_id","conversation_id"),
	CONSTRAINT "inbox_conversation_reads_rule_0" CHECK (last_read_seq>=0)
);
--> statement-breakpoint
ALTER TABLE "inbox_conversation_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"snoozed_until" timestamp (3) with time zone,
	"priority" text,
	"assignee_member_id" uuid,
	"labels" text[] DEFAULT '{}' NOT NULL,
	"sort_at" timestamp (3) with time zone NOT NULL,
	"last_incoming_at" timestamp (3) with time zone,
	"last_incoming_seq" bigint DEFAULT 0 NOT NULL,
	"last_human_reply_seq" bigint DEFAULT 0 NOT NULL,
	"needs_action_cleared_through_seq" bigint DEFAULT 0 NOT NULL,
	"needs_action_auto" boolean DEFAULT false NOT NULL,
	"needs_action_manual" boolean DEFAULT false NOT NULL,
	"needs_action" boolean DEFAULT false NOT NULL,
	"needs_action_reason" text,
	"last_message_kind" text,
	"last_message_direction" text,
	"last_message_preview" text,
	"search_text" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_conversations_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "inbox_conversations_key_1" UNIQUE("workspace_id","channel_id","id"),
	CONSTRAINT "inbox_conversations_key_2" UNIQUE("workspace_id","channel_id","contact_id"),
	CONSTRAINT "inbox_conversations_status_valid" CHECK ("status" in ('open', 'pending', 'snoozed', 'resolved')),
	CONSTRAINT "inbox_conversations_priority_valid" CHECK ("priority" in ('low', 'medium', 'high', 'urgent')),
	CONSTRAINT "inbox_conversations_needs_action_reason_valid" CHECK ("needs_action_reason" in ('customer_waiting', 'manual')),
	CONSTRAINT "inbox_conversations_last_message_kind_valid" CHECK ("last_message_kind" in ('text', 'media', 'template', 'location', 'contact_card', 'unsupported')),
	CONSTRAINT "inbox_conversations_last_message_direction_valid" CHECK ("last_message_direction" in ('incoming', 'outgoing')),
	CONSTRAINT "inbox_conversations_rule_0" CHECK (needs_action=((needs_action_auto or needs_action_manual) and status in ('open','pending'))),
	CONSTRAINT "inbox_conversations_rule_1" CHECK (needs_action_reason is null or needs_action),
	CONSTRAINT "inbox_conversations_rule_2" CHECK (char_length(last_message_preview)<=120),
	CONSTRAINT "inbox_conversations_rule_3" CHECK (char_length(search_text)<=600)
);
--> statement-breakpoint
ALTER TABLE "inbox_conversations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_erasure_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"customer_id" uuid,
	"status" text NOT NULL,
	"steps" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"requested_by_member_id" uuid NOT NULL,
	"completed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_erasure_requests_kind_valid" CHECK ("kind" in ('customer', 'workspace')),
	CONSTRAINT "inbox_erasure_requests_status_valid" CHECK ("status" in ('requested', 'in_progress', 'completed', 'failed')),
	CONSTRAINT "inbox_erasure_requests_rule_0" CHECK (kind<>'customer' or customer_id is not null)
);
--> statement-breakpoint
ALTER TABLE "inbox_erasure_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_message_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"content_type" text,
	"file_name" text,
	"byte_size" bigint,
	"provider_media_id" text,
	"storage_path" text,
	"copy_status" text DEFAULT 'pending' NOT NULL,
	"copy_attempts" integer DEFAULT 0 NOT NULL,
	"copy_next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"copy_locked_until" timestamp (3) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_message_attachments_key_0" UNIQUE("storage_path"),
	CONSTRAINT "inbox_message_attachments_kind_valid" CHECK ("kind" in ('image', 'video', 'audio', 'file', 'location', 'contact', 'sticker', 'story', 'share', 'unsupported')),
	CONSTRAINT "inbox_message_attachments_copy_status_valid" CHECK ("copy_status" in ('pending', 'copied', 'failed', 'expired')),
	CONSTRAINT "inbox_message_attachments_rule_0" CHECK (byte_size>=0),
	CONSTRAINT "inbox_message_attachments_rule_1" CHECK (char_length(file_name)<=255),
	CONSTRAINT "inbox_message_attachments_rule_2" CHECK (copy_status<>'copied' or storage_path is not null)
);
--> statement-breakpoint
ALTER TABLE "inbox_message_attachments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"provider_message_id" text,
	"provider_part_index" integer DEFAULT 0 NOT NULL,
	"direction" text NOT NULL,
	"origin" text NOT NULL,
	"kind" text NOT NULL,
	"is_private" boolean DEFAULT false NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"delivery_status" text,
	"provider_error_code" text,
	"sender_member_id" uuid,
	"client_message_id" uuid,
	"request_hash" text,
	"partial_delivery" boolean DEFAULT false NOT NULL,
	"send_abandoned" boolean DEFAULT false NOT NULL,
	"replay_expires_at" timestamp (3) with time zone,
	"content" text DEFAULT '' NOT NULL,
	"content_truncated" boolean DEFAULT false NOT NULL,
	"provider_created_at" timestamp (3) with time zone NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_messages_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "inbox_messages_key_1" UNIQUE("seq"),
	CONSTRAINT "inbox_messages_direction_valid" CHECK ("direction" in ('incoming', 'outgoing')),
	CONSTRAINT "inbox_messages_origin_valid" CHECK ("origin" in ('customer', 'seller', 'native_echo')),
	CONSTRAINT "inbox_messages_kind_valid" CHECK ("kind" in ('text', 'media', 'template', 'location', 'contact_card', 'unsupported')),
	CONSTRAINT "inbox_messages_delivery_status_valid" CHECK ("delivery_status" in ('pending', 'sent', 'delivered', 'read', 'failed')),
	CONSTRAINT "inbox_messages_rule_0" CHECK (provider_part_index>=0),
	CONSTRAINT "inbox_messages_rule_1" CHECK ((direction='incoming')=(origin='customer')),
	CONSTRAINT "inbox_messages_rule_2" CHECK (not is_private or origin='seller'),
	CONSTRAINT "inbox_messages_rule_3" CHECK ((origin='seller' and not is_private)=(delivery_status is not null)),
	CONSTRAINT "inbox_messages_rule_4" CHECK (not is_deleted or content=''),
	CONSTRAINT "inbox_messages_rule_5" CHECK (char_length(content)<=10000),
	CONSTRAINT "inbox_messages_rule_6" CHECK ((client_message_id is null)=(request_hash is null)),
	CONSTRAINT "inbox_messages_rule_7" CHECK (char_length(provider_error_code)<=64)
);
--> statement-breakpoint
ALTER TABLE "inbox_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"inbox_message_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"client_message_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"request_payload" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp (3) with time zone,
	"last_error_code" text,
	"provider_message_id" text,
	"sent_at" timestamp (3) with time zone,
	"parts_accepted" integer DEFAULT 0 NOT NULL,
	"parts_total" integer,
	"retry_blocked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_outbox_key_0" UNIQUE("workspace_id","inbox_message_id"),
	CONSTRAINT "inbox_outbox_key_1" UNIQUE("workspace_id","client_message_id"),
	CONSTRAINT "inbox_outbox_kind_valid" CHECK ("kind" in ('text', 'media', 'template')),
	CONSTRAINT "inbox_outbox_status_valid" CHECK ("status" in ('pending', 'sending', 'sent', 'failed', 'abandoned')),
	CONSTRAINT "inbox_outbox_rule_0" CHECK (status<>'sent' or (provider_message_id is not null and request_payload is null)),
	CONSTRAINT "inbox_outbox_rule_1" CHECK (parts_accepted>=0 and (parts_total is null or parts_total>=parts_accepted)),
	CONSTRAINT "inbox_outbox_rule_2" CHECK (attempts>=0)
);
--> statement-breakpoint
ALTER TABLE "inbox_outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbox_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"source" text NOT NULL,
	"event_type" text NOT NULL,
	"provider_event_ref" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload_redacted" jsonb,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp (3) with time zone,
	"last_error_code" text,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_webhook_events_key_0" UNIQUE("workspace_id","idempotency_key"),
	CONSTRAINT "inbox_webhook_events_source_valid" CHECK ("source" in ('whatsapp', 'instagram')),
	CONSTRAINT "inbox_webhook_events_event_type_valid" CHECK ("event_type" in ('inbound_message', 'echo_message', 'message_status')),
	CONSTRAINT "inbox_webhook_events_status_valid" CHECK ("status" in ('pending', 'processing', 'done', 'failed', 'dead')),
	CONSTRAINT "inbox_webhook_events_rule_0" CHECK (attempts>=0),
	CONSTRAINT "inbox_webhook_events_rule_1" CHECK (status<>'done' or processed_at is not null),
	CONSTRAINT "inbox_webhook_events_rule_2" CHECK (octet_length(payload_redacted::text)<=65536),
	CONSTRAINT "inbox_webhook_events_rule_3" CHECK (char_length(last_error_code)<=64)
);
--> statement-breakpoint
ALTER TABLE "inbox_webhook_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "quick_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"shortcut" text NOT NULL,
	"body" text NOT NULL,
	"created_by_member_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quick_replies_key_0" UNIQUE("workspace_id","shortcut"),
	CONSTRAINT "quick_replies_rule_0" CHECK (shortcut ~ '^[a-z0-9_-]{1,40}$'),
	CONSTRAINT "quick_replies_rule_1" CHECK (char_length(body) between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "quick_replies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "tags_key_1" UNIQUE("workspace_id","name_key"),
	CONSTRAINT "tags_rule_0" CHECK (char_length(name) between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "whatsapp_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"name" text NOT NULL,
	"language" text NOT NULL,
	"status" text NOT NULL,
	"category" text,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"meta_template_id" text,
	"last_synced_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_templates_key_0" UNIQUE("workspace_id","channel_id","name","language"),
	CONSTRAINT "whatsapp_templates_status_valid" CHECK ("status" in ('APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED')),
	CONSTRAINT "whatsapp_templates_rule_0" CHECK (char_length(name) between 1 and 512)
);
--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversation_timeline_events" ADD CONSTRAINT "conversation_timeline_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_timeline_events" ADD CONSTRAINT "conversation_timeline_events_conversation_id_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."inbox_conversations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_timeline_events" ADD CONSTRAINT "conversation_timeline_events_actor_member_id_fk" FOREIGN KEY ("workspace_id","actor_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customer_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_author_member_id_fk" FOREIGN KEY ("workspace_id","author_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_tags" ADD CONSTRAINT "customer_tags_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_tags" ADD CONSTRAINT "customer_tags_customer_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_tags" ADD CONSTRAINT "customer_tags_tag_id_fk" FOREIGN KEY ("workspace_id","tag_id") REFERENCES "public"."tags"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_tags" ADD CONSTRAINT "customer_tags_created_by_member_id_fk" FOREIGN KEY ("workspace_id","created_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_attachment_uploads" ADD CONSTRAINT "inbox_attachment_uploads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_attachment_uploads" ADD CONSTRAINT "inbox_attachment_uploads_member_id_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_attachment_uploads" ADD CONSTRAINT "inbox_attachment_uploads_consumed_message_id_fk" FOREIGN KEY ("workspace_id","consumed_message_id") REFERENCES "public"."inbox_messages"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_channel_credentials" ADD CONSTRAINT "inbox_channel_credentials_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_channel_credentials" ADD CONSTRAINT "inbox_channel_credentials_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_channels" ADD CONSTRAINT "inbox_channels_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_connect_attempts" ADD CONSTRAINT "inbox_connect_attempts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_connect_attempts" ADD CONSTRAINT "inbox_connect_attempts_member_id_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_connect_attempts" ADD CONSTRAINT "inbox_connect_attempts_reconnect_channel_id_fk" FOREIGN KEY ("workspace_id","reconnect_channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_connect_attempts" ADD CONSTRAINT "inbox_connect_attempts_result_channel_id_fk" FOREIGN KEY ("workspace_id","result_channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contact_aliases" ADD CONSTRAINT "inbox_contact_aliases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contact_aliases" ADD CONSTRAINT "inbox_contact_aliases_contact_id_fk" FOREIGN KEY ("workspace_id","channel_id","contact_id") REFERENCES "public"."inbox_contacts"("workspace_id","channel_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contacts" ADD CONSTRAINT "inbox_contacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contacts" ADD CONSTRAINT "inbox_contacts_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contacts" ADD CONSTRAINT "inbox_contacts_customer_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_contacts" ADD CONSTRAINT "inbox_contacts_customer_linked_by_member_id_fk" FOREIGN KEY ("workspace_id","customer_linked_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversation_reads" ADD CONSTRAINT "inbox_conversation_reads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversation_reads" ADD CONSTRAINT "inbox_conversation_reads_member_id_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversation_reads" ADD CONSTRAINT "inbox_conversation_reads_conversation_id_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."inbox_conversations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_contact_id_fk" FOREIGN KEY ("workspace_id","channel_id","contact_id") REFERENCES "public"."inbox_contacts"("workspace_id","channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_assignee_member_id_fk" FOREIGN KEY ("workspace_id","assignee_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_erasure_requests" ADD CONSTRAINT "inbox_erasure_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_erasure_requests" ADD CONSTRAINT "inbox_erasure_requests_customer_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_erasure_requests" ADD CONSTRAINT "inbox_erasure_requests_requested_by_member_id_fk" FOREIGN KEY ("workspace_id","requested_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_message_attachments" ADD CONSTRAINT "inbox_message_attachments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_message_attachments" ADD CONSTRAINT "inbox_message_attachments_message_id_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."inbox_messages"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_conversation_id_fk" FOREIGN KEY ("workspace_id","channel_id","conversation_id") REFERENCES "public"."inbox_conversations"("workspace_id","channel_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_sender_member_id_fk" FOREIGN KEY ("workspace_id","sender_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD CONSTRAINT "inbox_outbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD CONSTRAINT "inbox_outbox_conversation_id_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."inbox_conversations"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD CONSTRAINT "inbox_outbox_inbox_message_id_fk" FOREIGN KEY ("workspace_id","inbox_message_id") REFERENCES "public"."inbox_messages"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD CONSTRAINT "inbox_outbox_member_id_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_webhook_events" ADD CONSTRAINT "inbox_webhook_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_webhook_events" ADD CONSTRAINT "inbox_webhook_events_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_replies" ADD CONSTRAINT "quick_replies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_replies" ADD CONSTRAINT "quick_replies_created_by_member_id_fk" FOREIGN KEY ("workspace_id","created_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_templates" ADD CONSTRAINT "whatsapp_templates_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_notes_idx_0" ON "customer_notes" USING btree ("workspace_id","customer_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "customer_tags_idx_0" ON "customer_tags" USING btree ("workspace_id","tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customers_idx_0" ON "customers" USING btree ("workspace_id","phone_e164") WHERE phone_e164 is not null;--> statement-breakpoint
CREATE INDEX "inbox_attachment_uploads_idx_0" ON "inbox_attachment_uploads" USING btree ("expires_at") WHERE status in ('pending','validated','rejected');--> statement-breakpoint
CREATE INDEX "inbox_channels_idx_0" ON "inbox_channels" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "inbox_connect_attempts_idx_0" ON "inbox_connect_attempts" USING btree ("expires_at") WHERE status in ('open','calling_provider','unknown');--> statement-breakpoint
CREATE INDEX "inbox_contacts_idx_0" ON "inbox_contacts" USING btree ("workspace_id","customer_id") WHERE customer_id is not null;--> statement-breakpoint
CREATE INDEX "inbox_contacts_idx_1" ON "inbox_contacts" USING btree ("workspace_id","phone_e164") WHERE phone_e164 is not null;--> statement-breakpoint
CREATE INDEX "inbox_contacts_idx_2" ON "inbox_contacts" USING btree ("profile_next_attempt_at") WHERE profile_state='unknown';--> statement-breakpoint
CREATE INDEX "inbox_conversation_reads_idx_0" ON "inbox_conversation_reads" USING btree ("workspace_id","member_id") WHERE forced_unread;--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_0" ON "inbox_conversations" USING btree ("workspace_id","sort_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_1" ON "inbox_conversations" USING btree ("workspace_id","status","sort_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_2" ON "inbox_conversations" USING btree ("workspace_id","sort_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE needs_action;--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_3" ON "inbox_conversations" USING btree ("workspace_id","channel_id","sort_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_4" ON "inbox_conversations" USING btree ("workspace_id","assignee_member_id","sort_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_5" ON "inbox_conversations" USING btree ("workspace_id","last_incoming_at");--> statement-breakpoint
CREATE INDEX "inbox_conversations_idx_6" ON "inbox_conversations" USING btree ("workspace_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_erasure_requests_idx_0" ON "inbox_erasure_requests" USING btree ("workspace_id","customer_id") WHERE status in ('requested','in_progress');--> statement-breakpoint
CREATE INDEX "inbox_message_attachments_idx_0" ON "inbox_message_attachments" USING btree ("workspace_id","message_id");--> statement-breakpoint
CREATE INDEX "inbox_message_attachments_idx_1" ON "inbox_message_attachments" USING btree ("copy_next_attempt_at") WHERE copy_status in ('pending','failed');--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_messages_idx_0" ON "inbox_messages" USING btree ("workspace_id","channel_id","provider_message_id","provider_part_index") WHERE provider_message_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_messages_idx_1" ON "inbox_messages" USING btree ("workspace_id","client_message_id") WHERE client_message_id is not null;--> statement-breakpoint
CREATE INDEX "inbox_messages_idx_2" ON "inbox_messages" USING btree ("conversation_id","seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "inbox_messages_idx_3" ON "inbox_messages" USING btree ("conversation_id","seq" DESC NULLS LAST) WHERE not is_private;--> statement-breakpoint
CREATE INDEX "inbox_messages_idx_4" ON "inbox_messages" USING btree ("conversation_id","seq") WHERE direction='incoming';--> statement-breakpoint
CREATE INDEX "inbox_messages_idx_5" ON "inbox_messages" USING btree ("replay_expires_at") WHERE replay_expires_at is not null;--> statement-breakpoint
CREATE INDEX "inbox_outbox_idx_0" ON "inbox_outbox" USING btree ("created_at","id") WHERE status='pending';--> statement-breakpoint
CREATE INDEX "inbox_outbox_idx_1" ON "inbox_outbox" USING btree ("locked_until") WHERE status='sending';--> statement-breakpoint
CREATE INDEX "inbox_webhook_events_idx_0" ON "inbox_webhook_events" USING btree ("next_attempt_at","id") WHERE status in ('pending','failed');--> statement-breakpoint
CREATE INDEX "inbox_webhook_events_idx_1" ON "inbox_webhook_events" USING btree ("locked_until") WHERE status='processing';--> statement-breakpoint
CREATE INDEX "inbox_webhook_events_idx_2" ON "inbox_webhook_events" USING btree ("processed_at") WHERE status='done';