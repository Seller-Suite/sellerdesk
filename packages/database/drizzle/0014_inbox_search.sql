CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX inbox_search_trgm ON inbox_conversations USING gin (search_text gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX inbox_labels ON inbox_conversations USING gin (labels);
