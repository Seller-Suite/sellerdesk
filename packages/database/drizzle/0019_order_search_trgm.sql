-- pg_trgm is already used by inbox search. Resolve its schema for hosted Postgres.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
DO $migration$
DECLARE
  extension_schema text;
BEGIN
  SELECT n.nspname INTO STRICT extension_schema
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE extname = 'pg_trgm';
  EXECUTE format('CREATE INDEX orders_number_trgm ON public.orders USING gin (order_number %I.gin_trgm_ops)', extension_schema);
  EXECUTE format('CREATE INDEX order_items_name_trgm ON public.order_items USING gin (product_name %I.gin_trgm_ops)', extension_schema);
  EXECUTE format('CREATE INDEX order_items_sku_trgm ON public.order_items USING gin (sku %I.gin_trgm_ops)', extension_schema);
  EXECUTE format('CREATE INDEX customers_active_name_trgm ON public.customers USING gin (display_name %I.gin_trgm_ops) WHERE erased_at IS NULL', extension_schema);
  EXECUTE format('CREATE INDEX customers_active_phone_trgm ON public.customers USING gin (phone_e164 %I.gin_trgm_ops) WHERE erased_at IS NULL AND phone_e164 IS NOT NULL', extension_schema);
END;
$migration$;
