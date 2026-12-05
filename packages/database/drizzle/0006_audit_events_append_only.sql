-- audit_events is append-only: every UPDATE and DELETE is refused. A later migration replaces this function to allow
-- the definer-only retention purge (docs/unified-inbox/02 §1.5).
CREATE FUNCTION "public"."audit_events_reject_change"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only"
BEFORE UPDATE OR DELETE ON "public"."audit_events"
FOR EACH ROW EXECUTE FUNCTION "public"."audit_events_reject_change"();
