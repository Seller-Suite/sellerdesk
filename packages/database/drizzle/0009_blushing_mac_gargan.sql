ALTER TABLE "workspaces" DROP CONSTRAINT "workspaces_business_category_valid";--> statement-breakpoint
ALTER TABLE "workspaces" ALTER COLUMN "business_category" SET DEFAULT 'Other';--> statement-breakpoint
UPDATE "workspaces" SET "business_category" = CASE "business_category"
  WHEN 'fashion_apparel' THEN 'Clothing & Accessories'
  WHEN 'beauty_personal_care' THEN 'Beauty & Personal Care'
  WHEN 'food_beverage' THEN 'Food & Beverage'
  WHEN 'home_decor' THEN 'Furniture & Decor'
  WHEN 'jewellery_accessories' THEN 'Jewellery & Watches'
  WHEN 'electronics' THEN 'Electronics & Gadgets'
  WHEN 'handmade_crafts' THEN 'Handmade & Crafts'
  ELSE 'Other'
END;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_business_category_length" CHECK (char_length("workspaces"."business_category") between 1 and 80);