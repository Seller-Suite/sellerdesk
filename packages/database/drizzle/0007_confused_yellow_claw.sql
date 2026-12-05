CREATE TABLE "workspace_creation_requests" (
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_creation_requests_user_id_idempotency_key_pk" PRIMARY KEY("user_id","idempotency_key"),
	CONSTRAINT "workspace_creation_requests_key_length" CHECK (char_length("workspace_creation_requests"."idempotency_key") between 1 and 128)
);
--> statement-breakpoint
ALTER TABLE "workspace_creation_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspace_creation_requests" ADD CONSTRAINT "workspace_creation_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_creation_requests" ADD CONSTRAINT "workspace_creation_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspace_scoped" CHECK ("audit_events"."workspace_id" is not null or "audit_events"."action" like 'billing.%');