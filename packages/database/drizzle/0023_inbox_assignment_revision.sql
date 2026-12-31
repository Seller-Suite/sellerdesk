-- The assignment revision counts changes of assignee_member_id on a conversation. It is separate from the conversation
-- version, which every message and status change bumps, so a compare-and-set on it refuses a stale view (including an
-- A to B to A change of assignee) without refusing for unrelated activity. The trigger makes the revision monotonic
-- for every writer: only an assignee change moves it, and by exactly one.
ALTER TABLE "inbox_conversations" ADD COLUMN "assignment_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_assignment_revision_valid" CHECK (assignment_revision>=0);--> statement-breakpoint
CREATE FUNCTION "public"."inbox_conversations_bump_assignment_revision"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.assignee_member_id IS DISTINCT FROM OLD.assignee_member_id THEN
    NEW.assignment_revision := OLD.assignment_revision + 1;
  ELSE
    NEW.assignment_revision := OLD.assignment_revision;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "inbox_conversations_assignment_revision"
BEFORE UPDATE ON "public"."inbox_conversations"
FOR EACH ROW EXECUTE FUNCTION "public"."inbox_conversations_bump_assignment_revision"();
