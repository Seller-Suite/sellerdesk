CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
-- Hosted Postgres may already have pg_trgm installed outside the migration search path.
DO $migration$
DECLARE
  extension_schema text;
BEGIN
  SELECT n.nspname INTO STRICT extension_schema
  FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE extname = 'pg_trgm';
  EXECUTE format(
    'CREATE INDEX inbox_search_trgm ON inbox_conversations USING gin (search_text %I.gin_trgm_ops)',
    extension_schema
  );
END;
$migration$;
--> statement-breakpoint
CREATE INDEX inbox_labels ON inbox_conversations USING gin (labels);
