ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_catalog_price_key" UNIQUE("workspace_id","product_id","id","sale_price_minor");
--> statement-breakpoint
CREATE TABLE "catalog_option_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	CONSTRAINT "catalog_option_names_tenant_id" UNIQUE("workspace_id","id"),
	CONSTRAINT "catalog_option_names_normalized" UNIQUE("workspace_id","normalized_name"),
	CONSTRAINT "catalog_option_names_text_valid" CHECK (char_length("name") between 1 and 80 and char_length("normalized_name") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "catalog_option_names" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_option_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"option_name_id" uuid NOT NULL,
	"value" text NOT NULL,
	"normalized_value" text NOT NULL,
	CONSTRAINT "catalog_option_values_tenant_id" UNIQUE("workspace_id","option_name_id","id"),
	CONSTRAINT "catalog_option_values_normalized" UNIQUE("workspace_id","option_name_id","normalized_value"),
	CONSTRAINT "catalog_option_values_text_valid" CHECK (char_length("value") between 1 and 100 and char_length("normalized_value") between 1 and 100)
);
--> statement-breakpoint
ALTER TABLE "catalog_option_values" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_variant_details" (
	"workspace_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"regular_price_minor" integer NOT NULL,
	"discount_kind" text,
	"discount_value" integer,
	"sale_price_minor" integer NOT NULL,
	"combination_key" text,
	CONSTRAINT "catalog_variant_details_pk" PRIMARY KEY("workspace_id","variant_id"),
	CONSTRAINT "catalog_variant_details_combination" UNIQUE("workspace_id","product_id","combination_key"),
	CONSTRAINT "catalog_variant_details_regular_price_valid" CHECK (regular_price_minor between 0 and 2147483647),
	CONSTRAINT "catalog_variant_details_discount_valid" CHECK (case when discount_kind is null then discount_value is null and sale_price_minor = regular_price_minor when discount_kind = 'flat' then discount_value is not null and discount_value between 0 and regular_price_minor and sale_price_minor = regular_price_minor - discount_value when discount_kind = 'percent' then discount_value is not null and discount_value between 0 and 10000 and sale_price_minor = regular_price_minor - ((regular_price_minor::bigint * discount_value + 5000) / 10000) else false end),
	CONSTRAINT "catalog_variant_details_combination_length" CHECK (combination_key is null or char_length(combination_key) between 73 and 591)
);
--> statement-breakpoint
ALTER TABLE "catalog_variant_details" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "catalog_variant_options" (
	"workspace_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"option_name_id" uuid NOT NULL,
	"option_value_id" uuid NOT NULL,
	CONSTRAINT "catalog_variant_options_pk" PRIMARY KEY("workspace_id","variant_id","option_name_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_variant_options" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "catalog_option_names" ADD CONSTRAINT "catalog_option_names_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_option_values" ADD CONSTRAINT "catalog_option_values_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_option_values" ADD CONSTRAINT "catalog_option_values_name_fk" FOREIGN KEY ("workspace_id","option_name_id") REFERENCES "public"."catalog_option_names"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_variant_details" ADD CONSTRAINT "catalog_variant_details_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_variant_details" ADD CONSTRAINT "catalog_variant_details_variant_price_fk" FOREIGN KEY ("workspace_id","product_id","variant_id","sale_price_minor") REFERENCES "public"."product_variants"("workspace_id","product_id","id","sale_price_minor") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "catalog_variant_options" ADD CONSTRAINT "catalog_variant_options_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_variant_options" ADD CONSTRAINT "catalog_variant_options_details_fk" FOREIGN KEY ("workspace_id","variant_id") REFERENCES "public"."catalog_variant_details"("workspace_id","variant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_variant_options" ADD CONSTRAINT "catalog_variant_options_value_fk" FOREIGN KEY ("workspace_id","option_name_id","option_value_id") REFERENCES "public"."catalog_option_values"("workspace_id","option_name_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- The detail price FK is deferred so a future, authorized edit can update both rows atomically.
-- The existing order item snapshot price is not changed by this migration.
CREATE FUNCTION "public"."catalog_assert_variant_combination"(p_workspace_id uuid, p_variant_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  expected_key text;
  actual_key text;
  option_count bigint;
BEGIN
  SELECT combination_key INTO expected_key
  FROM public.catalog_variant_details
  WHERE workspace_id = p_workspace_id AND variant_id = p_variant_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT count(*), string_agg(option_name_id::text || ':' || option_value_id::text, '|'
    ORDER BY option_name_id::text COLLATE "C")
  INTO option_count, actual_key
  FROM public.catalog_variant_options
  WHERE workspace_id = p_workspace_id AND variant_id = p_variant_id;

  IF option_count > 8 OR expected_key IS DISTINCT FROM actual_key THEN
    RAISE EXCEPTION 'Catalog combination does not match its selected option values'
      USING ERRCODE = '23514', CONSTRAINT = 'catalog_variant_combination_consistent';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "public"."catalog_check_variant_combination"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM public.catalog_assert_variant_combination(OLD.workspace_id, OLD.variant_id);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM public.catalog_assert_variant_combination(NEW.workspace_id, NEW.variant_id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "catalog_variant_details_consistent"
AFTER INSERT OR UPDATE OR DELETE ON "public"."catalog_variant_details"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."catalog_check_variant_combination"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "catalog_variant_options_consistent"
AFTER INSERT OR UPDATE OR DELETE ON "public"."catalog_variant_options"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "public"."catalog_check_variant_combination"();
