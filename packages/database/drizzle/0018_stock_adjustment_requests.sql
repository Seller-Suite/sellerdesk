ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_key_0" UNIQUE("workspace_id","id");
--> statement-breakpoint
CREATE TABLE "stock_adjustment_requests" (
	"workspace_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"movement_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustment_requests_pk" PRIMARY KEY("workspace_id","idempotency_key"),
	CONSTRAINT "stock_adjustment_requests_key_0" UNIQUE("workspace_id","movement_id"),
	CONSTRAINT "stock_adjustment_requests_rule_0" CHECK ("idempotency_key" ~ '^[\x21-\x7E]{1,128}$'),
	CONSTRAINT "stock_adjustment_requests_rule_1" CHECK (request_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "stock_adjustment_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_adjustment_requests" ADD CONSTRAINT "stock_adjustment_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_requests" ADD CONSTRAINT "stock_adjustment_requests_movement_id_fk" FOREIGN KEY ("workspace_id","movement_id") REFERENCES "public"."stock_movements"("workspace_id","id") ON DELETE no action ON UPDATE no action;