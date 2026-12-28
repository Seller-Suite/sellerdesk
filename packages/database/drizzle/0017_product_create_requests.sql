CREATE TABLE "product_create_requests" (
	"workspace_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"product_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_create_requests_pk" PRIMARY KEY("workspace_id","idempotency_key"),
	CONSTRAINT "product_create_requests_key_0" UNIQUE("workspace_id","product_id"),
	CONSTRAINT "product_create_requests_rule_0" CHECK ("idempotency_key" ~ '^[\x21-\x7E]{1,128}$'),
	CONSTRAINT "product_create_requests_rule_1" CHECK (request_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "product_create_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_create_requests" ADD CONSTRAINT "product_create_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_create_requests" ADD CONSTRAINT "product_create_requests_product_id_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;