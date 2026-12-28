CREATE TABLE "inbox_send_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"provider_message_id" text NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_send_attempts_key_0" UNIQUE("workspace_id","channel_id","provider_message_id"),
	CONSTRAINT "inbox_send_attempts_status_valid" CHECK (status in ('sent','delivered','read','failed')),
	CONSTRAINT "inbox_send_attempts_rule_0" CHECK (attempt>=0)
);
--> statement-breakpoint
ALTER TABLE "inbox_send_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD COLUMN "template_name" text;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD COLUMN "template_language" text;--> statement-breakpoint
ALTER TABLE "inbox_send_attempts" ADD CONSTRAINT "inbox_send_attempts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_send_attempts" ADD CONSTRAINT "inbox_send_attempts_channel_id_fk" FOREIGN KEY ("workspace_id","channel_id") REFERENCES "public"."inbox_channels"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_send_attempts" ADD CONSTRAINT "inbox_send_attempts_message_id_fk" FOREIGN KEY ("workspace_id","message_id") REFERENCES "public"."inbox_messages"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbox_send_attempts_idx_0" ON "inbox_send_attempts" USING btree ("workspace_id","message_id","attempt");--> statement-breakpoint
UPDATE "inbox_outbox" SET "template_name" = "request_payload"->>'name', "template_language" = "request_payload"->>'language' WHERE "kind" = 'template' AND "request_payload" IS NOT NULL AND char_length("request_payload"->>'name') BETWEEN 1 AND 512 AND char_length("request_payload"->>'language') BETWEEN 1 AND 32;--> statement-breakpoint
ALTER TABLE "inbox_outbox" ADD CONSTRAINT "inbox_outbox_rule_3" CHECK ((template_name is null and template_language is null) or (kind='template' and template_name is not null and template_language is not null and char_length(template_name)<=512 and char_length(template_language)<=32));