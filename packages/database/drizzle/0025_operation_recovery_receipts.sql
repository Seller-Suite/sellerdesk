CREATE TABLE "operation_recovery_receipts" (
	"workspace_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"actor_hash" text NOT NULL,
	"fingerprint" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "operation_recovery_receipts_pk" PRIMARY KEY("workspace_id","operation_id"),
	CONSTRAINT "operation_recovery_receipts_uuid_v4" CHECK (operation_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
	CONSTRAINT "operation_recovery_receipts_actor_hash" CHECK (actor_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "operation_recovery_receipts_fingerprint" CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "operation_recovery_receipts_kind" CHECK ("kind" in ('manual_order_create', 'product_create', 'stock_adjustment', 'payment_record', 'refund_record')),
	CONSTRAINT "operation_recovery_receipts_status" CHECK ("status" in ('pending', 'committed', 'definitive_not_committed'))
);
--> statement-breakpoint
ALTER TABLE "operation_recovery_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_recovery_receipts" ADD CONSTRAINT "operation_recovery_receipts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_recovery_receipts" ADD CONSTRAINT "operation_recovery_receipts_member_fk" FOREIGN KEY ("workspace_id","member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_recovery_receipts_pending_scope_idx" ON "operation_recovery_receipts" USING btree ("workspace_id","member_id","actor_hash","kind") WHERE status = 'pending';
--> statement-breakpoint
-- Registrations can only start pending; a terminal receipt can never be reopened or rebound.
CREATE FUNCTION "public"."operation_recovery_receipts_guard_transition"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'invalid operation recovery registration' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF OLD.status <> 'pending'
      OR NEW.status NOT IN ('committed', 'definitive_not_committed')
      OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id
      OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
      OR NEW.member_id IS DISTINCT FROM OLD.member_id
      OR NEW.actor_hash IS DISTINCT FROM OLD.actor_hash
      OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
      OR NEW.kind IS DISTINCT FROM OLD.kind
    THEN
      RAISE EXCEPTION 'invalid operation recovery transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "operation_recovery_receipts_guard_transition"
BEFORE INSERT OR UPDATE ON "public"."operation_recovery_receipts"
FOR EACH ROW EXECUTE FUNCTION "public"."operation_recovery_receipts_guard_transition"();
