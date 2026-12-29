import * as domain from '@repo/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { productVariants } from './orders';
import { workspaces } from './workspaces';

/** Workspace option names are reusable across products; display text from the first writer is preserved. */
export const catalogOptionNames = pgTable(
  'catalog_option_names',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
  },
  (t) => [
    unique('catalog_option_names_tenant_id').on(t.workspaceId, t.id),
    unique('catalog_option_names_normalized').on(t.workspaceId, t.normalizedName),
    check(
      'catalog_option_names_text_valid',
      sql.raw(
        'char_length("name") between 1 and ' +
          domain.CATALOG_OPTION_NAME_MAX +
          ' and char_length("normalized_name") between 1 and ' +
          domain.CATALOG_OPTION_NAME_MAX
      )
    ),
  ]
).enableRLS();

/** Values belong to a specific option name in the same workspace, not a hard-coded product category. */
export const catalogOptionValues = pgTable(
  'catalog_option_values',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    optionNameId: uuid('option_name_id').notNull(),
    value: text('value').notNull(),
    normalizedValue: text('normalized_value').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'catalog_option_values_name_fk',
      columns: [t.workspaceId, t.optionNameId],
      foreignColumns: [catalogOptionNames.workspaceId, catalogOptionNames.id],
    }),
    unique('catalog_option_values_tenant_id').on(t.workspaceId, t.optionNameId, t.id),
    unique('catalog_option_values_normalized').on(t.workspaceId, t.optionNameId, t.normalizedValue),
    check(
      'catalog_option_values_text_valid',
      sql.raw(
        'char_length("value") between 1 and ' +
          domain.CATALOG_OPTION_VALUE_MAX +
          ' and char_length("normalized_value") between 1 and ' +
          domain.CATALOG_OPTION_VALUE_MAX
      )
    ),
  ]
).enableRLS();

/**
 * Optional enrichment for new variants. Legacy variants keep their old row/price shape unchanged.
 * The effective price is also the existing variant's sale price, checked via the composite FK.
 */
export const catalogVariantDetails = pgTable(
  'catalog_variant_details',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    productId: uuid('product_id').notNull(),
    variantId: uuid('variant_id').notNull(),
    regularPriceMinor: integer('regular_price_minor').notNull(),
    discountKind: text('discount_kind', { enum: ['flat', 'percent'] }),
    discountValue: integer('discount_value'),
    salePriceMinor: integer('sale_price_minor').notNull(),
    combinationKey: text('combination_key'),
  },
  (t) => [
    primaryKey({
      name: 'catalog_variant_details_pk',
      columns: [t.workspaceId, t.variantId],
    }),
    foreignKey({
      name: 'catalog_variant_details_variant_price_fk',
      columns: [t.workspaceId, t.productId, t.variantId, t.salePriceMinor],
      foreignColumns: [
        productVariants.workspaceId,
        productVariants.productId,
        productVariants.id,
        productVariants.salePriceMinor,
      ],
    }),
    unique('catalog_variant_details_combination').on(t.workspaceId, t.productId, t.combinationKey),
    check(
      'catalog_variant_details_regular_price_valid',
      sql.raw('regular_price_minor between 0 and ' + domain.MAX_MINOR_UNITS)
    ),
    check(
      'catalog_variant_details_discount_valid',
      sql.raw(
        'case when discount_kind is null then discount_value is null and sale_price_minor = regular_price_minor ' +
          "when discount_kind = 'flat' then discount_value is not null and discount_value between 0 and regular_price_minor " +
          'and sale_price_minor = regular_price_minor - discount_value ' +
          "when discount_kind = 'percent' then discount_value is not null and discount_value between 0 and 10000 " +
          'and sale_price_minor = regular_price_minor - ((regular_price_minor::bigint * discount_value + 5000) / 10000) ' +
          'else false end'
      )
    ),
    check(
      'catalog_variant_details_combination_length',
      sql.raw(
        'combination_key is null or char_length(combination_key) between 73 and ' +
          (domain.CATALOG_OPTIONS_PER_VARIANT_MAX * 74 - 1)
      )
    ),
  ]
).enableRLS();

/** Exactly one value for a variant and option name; the tenant-scoped foreign keys prevent mismatches. */
export const catalogVariantOptions = pgTable(
  'catalog_variant_options',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id),
    variantId: uuid('variant_id').notNull(),
    optionNameId: uuid('option_name_id').notNull(),
    optionValueId: uuid('option_value_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'catalog_variant_options_pk',
      columns: [t.workspaceId, t.variantId, t.optionNameId],
    }),
    foreignKey({
      name: 'catalog_variant_options_details_fk',
      columns: [t.workspaceId, t.variantId],
      foreignColumns: [catalogVariantDetails.workspaceId, catalogVariantDetails.variantId],
    }),
    foreignKey({
      name: 'catalog_variant_options_value_fk',
      columns: [t.workspaceId, t.optionNameId, t.optionValueId],
      foreignColumns: [
        catalogOptionValues.workspaceId,
        catalogOptionValues.optionNameId,
        catalogOptionValues.id,
      ],
    }),
  ]
).enableRLS();
