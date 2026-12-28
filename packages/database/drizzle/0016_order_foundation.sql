CREATE TABLE "order_counters" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"next_sequence" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_counters_rule_0" CHECK (next_sequence >= 1)
);
--> statement-breakpoint
ALTER TABLE "order_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"variant_label" text,
	"sku" text,
	"quantity" integer NOT NULL,
	"unit_price_minor" integer NOT NULL,
	"purchase_price_minor" integer,
	"tax_basis_points" integer NOT NULL,
	"discount_minor" integer NOT NULL,
	"gross_minor" integer NOT NULL,
	"net_minor" integer NOT NULL,
	"tax_minor" integer NOT NULL,
	"total_minor" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_items_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "order_items_key_1" UNIQUE("workspace_id","order_id","position"),
	CONSTRAINT "order_items_key_2" UNIQUE("workspace_id","id","variant_id"),
	CONSTRAINT "order_items_rule_0" CHECK (position between 1 and 100),
	CONSTRAINT "order_items_rule_1" CHECK (quantity between 1 and 10000),
	CONSTRAINT "order_items_rule_2" CHECK (unit_price_minor between 0 and 2147483647 and discount_minor between 0 and 2147483647 and gross_minor between 0 and 2147483647 and net_minor between 0 and 2147483647 and tax_minor between 0 and 2147483647 and total_minor between 0 and 2147483647 and (purchase_price_minor is null or purchase_price_minor between 0 and 2147483647)),
	CONSTRAINT "order_items_rule_3" CHECK (tax_basis_points between 0 and 10000),
	CONSTRAINT "order_items_rule_4" CHECK (gross_minor::bigint = unit_price_minor::bigint * quantity::bigint
        and discount_minor <= gross_minor
        and net_minor = gross_minor - discount_minor
        and tax_minor::bigint = (net_minor::bigint * tax_basis_points::bigint + 5000) / 10000
        and total_minor::bigint = net_minor::bigint + tax_minor::bigint),
	CONSTRAINT "order_items_rule_5" CHECK (char_length(product_name) between 1 and 200 and char_length(variant_label) between 1 and 200 and char_length(sku) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "order_items" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "order_payment_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"recorded_by_member_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_payment_entries_key_0" UNIQUE("workspace_id","idempotency_key"),
	CONSTRAINT "order_payment_entries_kind_valid" CHECK ("kind" in ('payment', 'refund')),
	CONSTRAINT "order_payment_entries_method_valid" CHECK ("method" in ('upi', 'cash', 'cod', 'bank_transfer', 'other')),
	CONSTRAINT "order_payment_entries_rule_0" CHECK (amount_minor between 1 and 2147483647),
	CONSTRAINT "order_payment_entries_rule_1" CHECK (char_length(reference) between 1 and 128),
	CONSTRAINT "order_payment_entries_rule_2" CHECK ("idempotency_key" ~ '^[\x21-\x7E]{1,128}$'),
	CONSTRAINT "order_payment_entries_rule_3" CHECK (request_hash ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "order_payment_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_sequence" integer NOT NULL,
	"order_number" text GENERATED ALWAYS AS ('ORD-' || case when order_sequence < 1000000 then lpad(order_sequence::text, 6, '0') else order_sequence::text end) STORED,
	"customer_id" uuid NOT NULL,
	"conversation_id" uuid,
	"currency" text NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"payment_status" text NOT NULL,
	"fulfilment_status" text DEFAULT 'unfulfilled' NOT NULL,
	"return_status" text DEFAULT 'none' NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"discount_minor" integer NOT NULL,
	"tax_minor" integer NOT NULL,
	"shipping_minor" integer NOT NULL,
	"total_minor" integer NOT NULL,
	"line_count" integer NOT NULL,
	"ship_recipient_name" text NOT NULL,
	"ship_phone" text NOT NULL,
	"ship_line1" text NOT NULL,
	"ship_line2" text,
	"ship_city" text NOT NULL,
	"ship_state" text NOT NULL,
	"ship_postal_code" text NOT NULL,
	"ship_country" text NOT NULL,
	"notes" text,
	"internal_note" text,
	"created_by_member_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "orders_key_1" UNIQUE("workspace_id","order_sequence"),
	CONSTRAINT "orders_key_2" UNIQUE("workspace_id","idempotency_key"),
	CONSTRAINT "orders_key_3" UNIQUE("workspace_id","order_number"),
	CONSTRAINT "orders_currency_valid" CHECK ("currency" in ('INR')),
	CONSTRAINT "orders_status_valid" CHECK ("status" in ('new', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned')),
	CONSTRAINT "orders_payment_status_valid" CHECK ("payment_status" in ('unpaid', 'partially_paid', 'paid', 'refunded')),
	CONSTRAINT "orders_fulfilment_status_valid" CHECK ("fulfilment_status" in ('unfulfilled', 'packed', 'shipped', 'delivered', 'rto')),
	CONSTRAINT "orders_return_status_valid" CHECK ("return_status" in ('none', 'requested', 'approved', 'rejected', 'received', 'closed')),
	CONSTRAINT "orders_rule_0" CHECK (order_sequence >= 1),
	CONSTRAINT "orders_rule_1" CHECK (subtotal_minor between 0 and 2147483647 and discount_minor between 0 and 2147483647 and tax_minor between 0 and 2147483647 and shipping_minor between 0 and 2147483647 and total_minor between 0 and 2147483647),
	CONSTRAINT "orders_rule_2" CHECK (discount_minor <= subtotal_minor and total_minor = subtotal_minor - discount_minor + tax_minor + shipping_minor),
	CONSTRAINT "orders_rule_3" CHECK (char_length(ship_recipient_name) between 1 and 120 and char_length(ship_line1) between 1 and 200 and char_length(ship_line2) between 1 and 200 and char_length(ship_city) between 1 and 100 and char_length(ship_state) between 1 and 100 and char_length(ship_postal_code) between 1 and 12),
	CONSTRAINT "orders_rule_4" CHECK ("ship_phone" ~ '^\+[1-9]\d{6,14}$'),
	CONSTRAINT "orders_rule_5" CHECK ("ship_country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "orders_rule_6" CHECK (ship_country <> 'IN' or ship_postal_code ~ '^[1-9]\d{5}$'),
	CONSTRAINT "orders_rule_7" CHECK (char_length(notes) <= 1000),
	CONSTRAINT "orders_rule_8" CHECK (char_length(internal_note) <= 1000),
	CONSTRAINT "orders_rule_9" CHECK ("idempotency_key" ~ '^[\x21-\x7E]{1,128}$'),
	CONSTRAINT "orders_rule_10" CHECK (request_hash ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "orders_rule_11" CHECK (line_count between 1 and 100),
	CONSTRAINT "orders_state_combination" CHECK ((status = 'new' and fulfilment_status = 'unfulfilled')
        or (status = 'confirmed' and fulfilment_status in ('unfulfilled', 'packed'))
        or (status = 'processing' and fulfilment_status in ('unfulfilled', 'packed', 'shipped'))
        or (status = 'shipped' and fulfilment_status in ('shipped', 'delivered', 'rto'))
        or (status = 'delivered' and fulfilment_status = 'delivered')
        or (status = 'cancelled' and fulfilment_status = 'unfulfilled')
        or (status = 'returned' and fulfilment_status in ('delivered', 'rto') and return_status in ('received', 'closed'))),
	CONSTRAINT "orders_return_requires_parcel" CHECK (return_status = 'none' or fulfilment_status in ('delivered', 'rto'))
);
--> statement-breakpoint
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text,
	"label" text,
	"sale_price_minor" integer NOT NULL,
	"purchase_price_minor" integer,
	"tax_basis_points" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"on_hand" integer DEFAULT 0 NOT NULL,
	"reserved" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_variants_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "product_variants_status_valid" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "product_variants_rule_0" CHECK (char_length("sku") between 1 and 64),
	CONSTRAINT "product_variants_rule_1" CHECK (char_length("label") between 1 and 200),
	CONSTRAINT "product_variants_rule_2" CHECK (sale_price_minor between 0 and 2147483647),
	CONSTRAINT "product_variants_rule_3" CHECK (purchase_price_minor between 0 and 2147483647),
	CONSTRAINT "product_variants_rule_4" CHECK (tax_basis_points between 0 and 10000),
	CONSTRAINT "product_variants_rule_5" CHECK (on_hand >= 0 and reserved >= 0 and reserved <= on_hand),
	CONSTRAINT "product_variants_rule_6" CHECK (on_hand <= 2147483647)
);
--> statement-breakpoint
ALTER TABLE "product_variants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" text,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_key_0" UNIQUE("workspace_id","id"),
	CONSTRAINT "products_status_valid" CHECK ("status" in ('active', 'archived')),
	CONSTRAINT "products_rule_0" CHECK (char_length("name") between 1 and 200),
	CONSTRAINT "products_rule_1" CHECK (char_length("description") <= 2000),
	CONSTRAINT "products_rule_2" CHECK (char_length("category") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"order_item_id" uuid,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"inspected" boolean DEFAULT false NOT NULL,
	"reason" text,
	"created_by_member_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_kind_valid" CHECK ("kind" in ('reserve', 'release', 'deduct', 'restock', 'adjustment')),
	CONSTRAINT "stock_movements_rule_0" CHECK ((kind = 'adjustment' and order_item_id is null and quantity <> 0 and abs(quantity) <= 2147483647) or (kind <> 'adjustment' and order_item_id is not null and quantity between 1 and 10000)),
	CONSTRAINT "stock_movements_rule_1" CHECK (kind <> 'restock' or inspected),
	CONSTRAINT "stock_movements_rule_2" CHECK ((kind = 'adjustment') = (reason is not null)),
	CONSTRAINT "stock_movements_rule_3" CHECK (reason is null or (char_length(reason) between 1 and 200 and reason ~ '[^[:space:]]'))
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "order_counters" ADD CONSTRAINT "order_counters_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."orders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_fk" FOREIGN KEY ("workspace_id","variant_id") REFERENCES "public"."product_variants"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_entries" ADD CONSTRAINT "order_payment_entries_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_entries" ADD CONSTRAINT "order_payment_entries_order_id_fk" FOREIGN KEY ("workspace_id","order_id") REFERENCES "public"."orders"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_payment_entries" ADD CONSTRAINT "order_payment_entries_recorded_by_member_id_fk" FOREIGN KEY ("workspace_id","recorded_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fk" FOREIGN KEY ("workspace_id","customer_id") REFERENCES "public"."customers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_conversation_id_fk" FOREIGN KEY ("workspace_id","conversation_id") REFERENCES "public"."inbox_conversations"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_created_by_member_id_fk" FOREIGN KEY ("workspace_id","created_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_fk" FOREIGN KEY ("workspace_id","product_id") REFERENCES "public"."products"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_fk" FOREIGN KEY ("workspace_id","variant_id") REFERENCES "public"."product_variants"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_order_item_variant_id_fk" FOREIGN KEY ("workspace_id","order_item_id","variant_id") REFERENCES "public"."order_items"("workspace_id","id","variant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_member_id_fk" FOREIGN KEY ("workspace_id","created_by_member_id") REFERENCES "public"."workspace_members"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_items_idx_0" ON "order_items" USING btree ("workspace_id","variant_id");--> statement-breakpoint
CREATE INDEX "order_payment_entries_idx_0" ON "order_payment_entries" USING btree ("workspace_id","order_id","recorded_at");--> statement-breakpoint
CREATE INDEX "orders_idx_0" ON "orders" USING btree ("workspace_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "orders_idx_1" ON "orders" USING btree ("workspace_id","customer_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_idx_0" ON "product_variants" USING btree ("workspace_id","sku") WHERE sku is not null;--> statement-breakpoint
CREATE INDEX "product_variants_idx_1" ON "product_variants" USING btree ("workspace_id","product_id");--> statement-breakpoint
CREATE INDEX "products_idx_0" ON "products" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_idx_0" ON "stock_movements" USING btree ("workspace_id","order_item_id","kind") WHERE order_item_id is not null;--> statement-breakpoint
CREATE INDEX "stock_movements_idx_1" ON "stock_movements" USING btree ("workspace_id","variant_id","created_at" DESC NULLS LAST);--> statement-breakpoint

-- Order counter: one atomic statement allocates the next workspace-scoped order sequence. The increment rolls back
-- with the caller's transaction, so numbers are gap-free; concurrent callers for one workspace are serialised by the row lock.
CREATE FUNCTION "public"."allocate_order_sequence"(p_workspace_id uuid) RETURNS integer
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO "public"."order_counters" ("workspace_id", "next_sequence") VALUES (p_workspace_id, 2)
  ON CONFLICT ("workspace_id") DO UPDATE
    SET "next_sequence" = "order_counters"."next_sequence" + 1, "updated_at" = now()
  RETURNING "next_sequence" - 1;
$$;--> statement-breakpoint
-- Append-only history: order lines, stock movements and payment entries are never updated or deleted, and an order is never
-- deleted. There is deliberately no bypass here. Workspace teardown and customer erasure need a separate governed, audited
-- retention pathway (see docs/order-management/01-domain-spec.md, "Retention and erasure"), which is a pre-live blocker.
CREATE FUNCTION "public"."order_history_reject_change"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "order_items_append_only"
BEFORE UPDATE OR DELETE ON "public"."order_items"
FOR EACH ROW EXECUTE FUNCTION "public"."order_history_reject_change"();--> statement-breakpoint
CREATE TRIGGER "stock_movements_append_only"
BEFORE UPDATE OR DELETE ON "public"."stock_movements"
FOR EACH ROW EXECUTE FUNCTION "public"."order_history_reject_change"();--> statement-breakpoint
CREATE TRIGGER "order_payment_entries_append_only"
BEFORE UPDATE OR DELETE ON "public"."order_payment_entries"
FOR EACH ROW EXECUTE FUNCTION "public"."order_history_reject_change"();--> statement-breakpoint
CREATE TRIGGER "orders_no_delete"
BEFORE DELETE ON "public"."orders"
FOR EACH ROW EXECUTE FUNCTION "public"."order_history_reject_change"();--> statement-breakpoint
-- The order snapshot (customer, link, currency, totals, line count, shipping address, number, idempotency and creator) is
-- fixed at creation, and a cancelled or returned order never changes status again. Only the states and notes move.
CREATE FUNCTION "public"."orders_guard_update"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (NEW.id, NEW.workspace_id, NEW.order_sequence, NEW.customer_id, NEW.conversation_id, NEW.currency,
      NEW.subtotal_minor, NEW.discount_minor, NEW.tax_minor, NEW.shipping_minor, NEW.total_minor, NEW.line_count,
      NEW.ship_recipient_name, NEW.ship_phone, NEW.ship_line1, NEW.ship_line2, NEW.ship_city, NEW.ship_state,
      NEW.ship_postal_code, NEW.ship_country, NEW.idempotency_key, NEW.request_hash, NEW.created_by_member_id,
      NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.workspace_id, OLD.order_sequence, OLD.customer_id, OLD.conversation_id, OLD.currency,
      OLD.subtotal_minor, OLD.discount_minor, OLD.tax_minor, OLD.shipping_minor, OLD.total_minor, OLD.line_count,
      OLD.ship_recipient_name, OLD.ship_phone, OLD.ship_line1, OLD.ship_line2, OLD.ship_city, OLD.ship_state,
      OLD.ship_postal_code, OLD.ship_country, OLD.idempotency_key, OLD.request_hash, OLD.created_by_member_id,
      OLD.created_at) THEN
    RAISE EXCEPTION 'orders snapshot columns are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status IN ('cancelled', 'returned') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a % order cannot change status', OLD.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "orders_guard_update"
BEFORE UPDATE ON "public"."orders"
FOR EACH ROW EXECUTE FUNCTION "public"."orders_guard_update"();--> statement-breakpoint
-- At commit, an order has exactly the number of lines it was created with (orders.line_count, 1 to 100) and its totals equal
-- those lines: subtotal, discount and tax are the line sums, and the total adds shipping. Deferred so the order and its lines
-- can be inserted in one transaction. The line count seals the initial assembly: a line inserted into a committed order
-- makes the count one too high, so the commit fails even when the extra line has no value.
CREATE FUNCTION "public"."orders_assert_item_totals"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_workspace_id uuid := NEW.workspace_id;
  v_order_id uuid;
  v_lines bigint;
  v_gross bigint;
  v_discount bigint;
  v_tax bigint;
  v_total bigint;
  v_order "public"."orders"%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    v_order_id := NEW.id;
  ELSE
    v_order_id := NEW.order_id;
  END IF;
  SELECT * INTO v_order FROM "public"."orders" WHERE workspace_id = v_workspace_id AND id = v_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT count(*), coalesce(sum(gross_minor), 0), coalesce(sum(discount_minor), 0),
         coalesce(sum(tax_minor), 0), coalesce(sum(total_minor), 0)
    INTO v_lines, v_gross, v_discount, v_tax, v_total
    FROM "public"."order_items" WHERE workspace_id = v_workspace_id AND order_id = v_order_id;
  IF v_lines <> v_order.line_count
     OR v_gross <> v_order.subtotal_minor
     OR v_discount <> v_order.discount_minor
     OR v_tax <> v_order.tax_minor
     OR v_total + v_order.shipping_minor <> v_order.total_minor THEN
    RAISE EXCEPTION 'order totals or line count do not match the order lines'
      USING ERRCODE = 'check_violation', TABLE = 'orders', CONSTRAINT = 'orders_item_totals';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "orders_item_totals"
AFTER INSERT ON "public"."orders"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."orders_assert_item_totals"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "order_items_item_totals"
AFTER INSERT ON "public"."order_items"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."orders_assert_item_totals"();--> statement-breakpoint
-- Payment ledger, step 1 (BEFORE INSERT): locks the order row so concurrent entries for one order are serialised, then
-- refuses a payment above the remaining amount or a refund above the net paid. It changes nothing: an entry that the insert
-- will not store (the same id, or the same workspace idempotency key, already exists, so a plain insert fails on the unique
-- constraint and ON CONFLICT DO NOTHING skips it) is returned untouched. A retry therefore sees a duplicate, never a false
-- overpayment, and a skipped insert can never change an order.
CREATE FUNCTION "public"."order_payment_entries_guard_insert"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_total integer;
  v_paid bigint;
  v_refunded bigint;
  v_net bigint;
BEGIN
  SELECT total_minor INTO v_total FROM "public"."orders"
    WHERE workspace_id = NEW.workspace_id AND id = NEW.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "public"."order_payment_entries"
    WHERE id = NEW.id OR (workspace_id = NEW.workspace_id AND idempotency_key = NEW.idempotency_key)
  ) THEN
    RETURN NEW;
  END IF;
  SELECT coalesce(sum(amount_minor) FILTER (WHERE kind = 'payment'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE kind = 'refund'), 0)
    INTO v_paid, v_refunded
    FROM "public"."order_payment_entries"
    WHERE workspace_id = NEW.workspace_id AND order_id = NEW.order_id;
  v_net := v_paid - v_refunded;
  IF NEW.kind = 'payment' AND v_net + NEW.amount_minor > v_total THEN
    RAISE EXCEPTION 'order_overpayment: payment exceeds the remaining order amount'
      USING ERRCODE = 'check_violation', TABLE = 'order_payment_entries', CONSTRAINT = 'order_payment_entries_overpayment';
  END IF;
  IF NEW.kind = 'refund' AND NEW.amount_minor > v_net THEN
    RAISE EXCEPTION 'order_refund_exceeds_paid: refund exceeds the net amount paid'
      USING ERRCODE = 'check_violation', TABLE = 'order_payment_entries', CONSTRAINT = 'order_payment_entries_refund_exceeds_paid';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "order_payment_entries_guard_insert"
BEFORE INSERT ON "public"."order_payment_entries"
FOR EACH ROW EXECUTE FUNCTION "public"."order_payment_entries_guard_insert"();--> statement-breakpoint
-- Payment ledger, step 2 (AFTER INSERT): runs only for a row that was actually stored, and recomputes orders.payment_status
-- from the ledger. The order row is still locked by step 1 in the same transaction. Status follows the contract's
-- derivePaymentStatus: refunded if something was refunded and the net is 0, paid if the net reaches the total (so a
-- zero-total order is paid), partially_paid if the net is above 0, else unpaid.
CREATE FUNCTION "public"."order_payment_entries_apply_insert"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_total integer;
  v_paid bigint;
  v_refunded bigint;
  v_net bigint;
BEGIN
  SELECT total_minor INTO v_total FROM "public"."orders"
    WHERE workspace_id = NEW.workspace_id AND id = NEW.order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount_minor) FILTER (WHERE kind = 'payment'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE kind = 'refund'), 0)
    INTO v_paid, v_refunded
    FROM "public"."order_payment_entries"
    WHERE workspace_id = NEW.workspace_id AND order_id = NEW.order_id;
  v_net := v_paid - v_refunded;
  UPDATE "public"."orders"
    SET payment_status = CASE
          WHEN v_refunded > 0 AND v_net = 0 THEN 'refunded'
          WHEN v_net >= v_total THEN 'paid'
          WHEN v_net > 0 THEN 'partially_paid'
          ELSE 'unpaid'
        END,
        updated_at = now()
    WHERE workspace_id = NEW.workspace_id AND id = NEW.order_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "order_payment_entries_apply_insert"
AFTER INSERT ON "public"."order_payment_entries"
FOR EACH ROW EXECUTE FUNCTION "public"."order_payment_entries_apply_insert"();--> statement-breakpoint
-- Payment ledger, step 3 (deferred, at commit): independently re-reads the ledger and requires orders.payment_status to
-- equal the status it implies, and the net paid to stay within 0 to the total. It does not trust steps 1 and 2, so a direct
-- insert or update of payment_status that disagrees with the ledger cannot commit, while the update step 2 makes is accepted
-- because it agrees. It also fires when an order is inserted (a zero-total order must be inserted as paid) and when a
-- ledger entry is inserted.
CREATE FUNCTION "public"."orders_assert_payment_status"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  v_order_id uuid;
  v_total integer;
  v_status text;
  v_paid bigint;
  v_refunded bigint;
  v_net bigint;
  v_expected text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    v_order_id := NEW.id;
  ELSE
    v_order_id := NEW.order_id;
  END IF;
  SELECT total_minor, payment_status INTO v_total, v_status FROM "public"."orders"
    WHERE workspace_id = NEW.workspace_id AND id = v_order_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount_minor) FILTER (WHERE kind = 'payment'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE kind = 'refund'), 0)
    INTO v_paid, v_refunded
    FROM "public"."order_payment_entries"
    WHERE workspace_id = NEW.workspace_id AND order_id = v_order_id;
  v_net := v_paid - v_refunded;
  IF v_net < 0 OR v_net > v_total THEN
    RAISE EXCEPTION 'order_payment_ledger_out_of_range: net paid is outside 0 to the order total'
      USING ERRCODE = 'check_violation', TABLE = 'order_payment_entries', CONSTRAINT = 'order_payment_entries_ledger_range';
  END IF;
  v_expected := CASE
    WHEN v_refunded > 0 AND v_net = 0 THEN 'refunded'
    WHEN v_net >= v_total THEN 'paid'
    WHEN v_net > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END;
  IF v_status <> v_expected THEN
    RAISE EXCEPTION 'orders_payment_status_ledger: payment_status % does not match the ledger (%)', v_status, v_expected
      USING ERRCODE = 'check_violation', TABLE = 'orders', CONSTRAINT = 'orders_payment_status_ledger';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "orders_payment_status_ledger"
AFTER INSERT OR UPDATE OF payment_status ON "public"."orders"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."orders_assert_payment_status"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "order_payment_entries_payment_status_ledger"
AFTER INSERT ON "public"."order_payment_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."orders_assert_payment_status"();
