ALTER TABLE "workspaces" ADD COLUMN "business_category" text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "country" text DEFAULT 'IN' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "currency" text DEFAULT 'INR' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "website_url" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "tax_id" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "company_email" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_business_category_valid" CHECK ("business_category" in ('fashion_apparel', 'beauty_personal_care', 'food_beverage', 'home_decor', 'jewellery_accessories', 'electronics', 'handmade_crafts', 'other'));--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_country_format" CHECK ("country" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_description_length" CHECK (char_length("workspaces"."description") between 1 and 1000);--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_website_url_format" CHECK (char_length("workspaces"."website_url") <= 2048 and "website_url" ~ '^https?:\/\/\S+$');--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_tax_id_length" CHECK (char_length("workspaces"."tax_id") between 1 and 50);--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_company_email_format" CHECK (char_length("workspaces"."company_email") <= 254 and "company_email" ~ '^[^@\s]+@[^@\s]+$');