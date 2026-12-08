CREATE TABLE "billing_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_accounts_status_valid" CHECK ("status" in ('active', 'suspended')),
	CONSTRAINT "billing_accounts_currency_valid" CHECK ("currency" in ('INR', 'USD'))
);
--> statement-breakpoint
ALTER TABLE "billing_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"billing_account_id" uuid NOT NULL,
	"plan_code" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"provider_subscription_id" text,
	"limits" jsonb NOT NULL,
	"price_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"current_period_end" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_plan_code_valid" CHECK ("plan_code" in ('basic', 'growth', 'pro')),
	CONSTRAINT "subscriptions_status_valid" CHECK ("status" in ('active', 'past_due')),
	CONSTRAINT "subscriptions_source_valid" CHECK ("source" in ('system', 'gateway')),
	CONSTRAINT "subscriptions_ended_reason_valid" CHECK ("subscriptions"."ended_reason" is null or "ended_reason" in ('replaced', 'canceled', 'expired')),
	CONSTRAINT "subscriptions_ended_reason_matches_end" CHECK (("subscriptions"."ended_at" is null) = ("subscriptions"."ended_reason" is null)),
	CONSTRAINT "subscriptions_currency_valid" CHECK ("currency" in ('INR', 'USD')),
	CONSTRAINT "subscriptions_price_minor_valid" CHECK ("subscriptions"."price_minor" >= 0),
	CONSTRAINT "subscriptions_limits_is_object" CHECK (jsonb_typeof("subscriptions"."limits") = 'object')
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "billing_account_id" uuid;--> statement-breakpoint
-- Back-fill: each existing workspace is billed to its earliest active owner's billing account on the free Basic plan.
-- Only active owner memberships count (removed_at is null, as in findMembership), so a soft-removed owner never gets an account.
-- Active workspaces are visited first, so an account's currency follows its owner's earliest active workspace:
-- INR for India or an INR business, otherwise USD. A deleting workspace is still billed to its owner's account.
-- A workspace with no active owner gets its own account with no owner, on the same Basic snapshot.
-- The limits below are the Basic snapshot as of this migration (packages/contracts/src/plans.ts); Basic is free.
DO $$
DECLARE
	workspace_row record;
	owner_id uuid;
	account_id uuid;
	billing_currency text;
BEGIN
	FOR workspace_row IN SELECT "id", "country", "currency" FROM "workspaces" ORDER BY ("status" = 'active') DESC, "created_at", "id" LOOP
		SELECT "user_id" INTO owner_id FROM "workspace_members"
			WHERE "workspace_id" = workspace_row."id" AND "role" = 'owner' AND "user_id" IS NOT NULL AND "removed_at" IS NULL
			ORDER BY "joined_at", "id" LIMIT 1;
		account_id := NULL;
		IF owner_id IS NOT NULL THEN
			SELECT "id" INTO account_id FROM "billing_accounts" WHERE "owner_user_id" = owner_id;
		END IF;
		IF account_id IS NULL THEN
			IF workspace_row."country" = 'IN' OR workspace_row."currency" = 'INR' THEN
				billing_currency := 'INR';
			ELSE
				billing_currency := 'USD';
			END IF;
			INSERT INTO "billing_accounts" ("owner_user_id", "currency") VALUES (owner_id, billing_currency) RETURNING "id" INTO account_id;
			INSERT INTO "subscriptions" ("billing_account_id", "plan_code", "source", "limits", "price_minor", "currency")
				VALUES (account_id, 'basic', 'system', '{"workspaces.max": 1, "members.max": 1, "products.max": 20, "orders.max": 50}'::jsonb, 0, billing_currency);
		END IF;
		UPDATE "workspaces" SET "billing_account_id" = account_id WHERE "id" = workspace_row."id";
	END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "workspaces" ALTER COLUMN "billing_account_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_accounts" ADD CONSTRAINT "billing_accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_billing_account_id_billing_accounts_id_fk" FOREIGN KEY ("billing_account_id") REFERENCES "public"."billing_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_accounts_owner_user_unique" ON "billing_accounts" USING btree ("owner_user_id") WHERE "billing_accounts"."owner_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_current_per_account_unique" ON "subscriptions" USING btree ("billing_account_id") WHERE "subscriptions"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_provider_subscription_unique" ON "subscriptions" USING btree ("provider_subscription_id") WHERE "subscriptions"."provider_subscription_id" is not null;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_billing_account_id_billing_accounts_id_fk" FOREIGN KEY ("billing_account_id") REFERENCES "public"."billing_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspaces_billing_account_id_idx" ON "workspaces" USING btree ("billing_account_id");