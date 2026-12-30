ALTER TABLE "orders" ALTER COLUMN "ship_recipient_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_line1" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_city" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_state" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_postal_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "ship_country" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "fulfilment_method" text DEFAULT 'courier' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_fulfilment_method_valid" CHECK ("fulfilment_method" in ('courier', 'local_delivery', 'pickup', 'counter'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_address_by_method" CHECK ((fulfilment_method in ('courier', 'local_delivery')
          and ship_recipient_name is not null and ship_phone is not null and ship_line1 is not null
          and ship_city is not null and ship_state is not null and ship_postal_code is not null
          and ship_country is not null)
        or (fulfilment_method in ('pickup', 'counter')
          and ship_recipient_name is null and ship_phone is null and ship_line1 is null and ship_line2 is null
          and ship_city is null and ship_state is null and ship_postal_code is null and ship_country is null));--> statement-breakpoint
-- The fulfilment method is part of the order snapshot: it is fixed at creation with the totals and the shipping address.
-- Existing orders took the column default (courier) and keep their address, so the new address rule holds for them.
CREATE OR REPLACE FUNCTION "public"."orders_guard_update"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (NEW.id, NEW.workspace_id, NEW.order_sequence, NEW.customer_id, NEW.conversation_id, NEW.currency,
      NEW.subtotal_minor, NEW.discount_minor, NEW.tax_minor, NEW.shipping_minor, NEW.total_minor, NEW.line_count,
      NEW.fulfilment_method,
      NEW.ship_recipient_name, NEW.ship_phone, NEW.ship_line1, NEW.ship_line2, NEW.ship_city, NEW.ship_state,
      NEW.ship_postal_code, NEW.ship_country, NEW.idempotency_key, NEW.request_hash, NEW.created_by_member_id,
      NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.workspace_id, OLD.order_sequence, OLD.customer_id, OLD.conversation_id, OLD.currency,
      OLD.subtotal_minor, OLD.discount_minor, OLD.tax_minor, OLD.shipping_minor, OLD.total_minor, OLD.line_count,
      OLD.fulfilment_method,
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
$$;
