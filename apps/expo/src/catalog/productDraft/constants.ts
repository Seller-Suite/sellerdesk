import {
  CATALOG_OPTION_NAME_MAX,
  CATALOG_OPTION_VALUE_MAX,
  CATALOG_OPTIONS_PER_VARIANT_MAX,
  PRODUCT_VARIANTS_MAX,
  SKU_MAX_LENGTH,
} from '@repo/contracts';

import type { DiscountKind, VariantRowFields } from './types';

export { PRODUCT_VARIANTS_MAX } from '@repo/contracts';

/** Option names a product may use; the shared contract caps the options on a single variant. */
export const PRODUCT_OPTIONS_MAX = CATALOG_OPTIONS_PER_VARIANT_MAX;

/** Values one option may hold in the draft, so even incomplete edits stay bounded. */
export const OPTION_VALUES_MAX = PRODUCT_VARIANTS_MAX;

/** The only supported currency (INR) has two minor-unit digits; the server remains the price authority. */
export const PRICE_FRACTION_DIGITS = 2;

/** The row key of a simple product's one default variant, which has no option values. */
export const DEFAULT_ROW_KEY = '';

/** Separates value ids inside a row key; ids never contain it. */
export const ROW_KEY_SEPARATOR = ',';

/** Whole or two-decimal amounts in major units, with no sign, grouping or exponent. */
export const MONEY_TEXT_PATTERN = /^(\d{1,10})(?:\.(\d{1,2}))?$/;

/** Whole or two-decimal percentages with no sign, grouping or exponent. */
export const PERCENT_TEXT_PATTERN = /^(\d{1,3})(?:\.(\d{1,2}))?$/;

export const DRAFT_MESSAGES = {
  NAME_REQUIRED: 'Enter a product name.',
  NAME_INVALID: 'Use a shorter single-line product name.',
  DESCRIPTION_INVALID: 'Use a shorter description without control characters.',
  CATEGORY_INVALID: 'Use a shorter single-line category.',
  OPTIONS_TOO_MANY: `Use at most ${PRODUCT_OPTIONS_MAX} options.`,
  OPTION_NAME_REQUIRED: 'Name this option or remove it.',
  OPTION_NAME_INVALID: `Use a single-line option name of up to ${CATALOG_OPTION_NAME_MAX} characters.`,
  OPTION_NAME_DUPLICATE: 'Option names must be different.',
  OPTION_VALUES_REQUIRED: 'Add at least one value to this option.',
  VALUE_REQUIRED: 'Enter a value or remove it.',
  VALUE_INVALID: `Use a single-line value of up to ${CATALOG_OPTION_VALUE_MAX} characters.`,
  VALUE_DUPLICATE: 'Values within an option must be different.',
  VARIANTS_TOO_MANY: `These options make more than ${PRODUCT_VARIANTS_MAX} variants. Remove a value or an option.`,
  SKU_INVALID: `Use a single-line SKU of up to ${SKU_MAX_LENGTH} characters.`,
  SKU_DUPLICATE: 'Each variant needs its own SKU.',
  PRICE_REQUIRED: 'Enter a price.',
  PRICE_INVALID: 'Enter an amount such as 499 or 499.50.',
  DISCOUNT_REQUIRED: 'Enter a discount or choose no discount.',
  DISCOUNT_FLAT_INVALID: 'Enter a discount amount such as 50 or 50.50.',
  DISCOUNT_PERCENT_INVALID: 'Enter a percentage from 0 to 100, such as 12.5.',
  DISCOUNT_TOO_LARGE: 'The discount cannot exceed the price.',
  LABEL_TOO_LONG: 'This option combination is too long. Shorten its names or values.',
  LABEL_DUPLICATE: 'Each variant needs a different combination.',
  CONTRACT_INVALID: 'Check the product options and variant details.',
} as const;

/** The fields of a row nobody has edited yet: no SKU, no price and no discount. */
export const EMPTY_ROW_FIELDS: VariantRowFields = {
  sku: '',
  regularPrice: '',
  discountKind: 'none',
  discountValue: '',
};

/** The discount types a row offers, in display order. */
export const DISCOUNT_KIND_CHOICES: { kind: DiscountKind; label: string }[] = [
  { kind: 'none', label: 'None' },
  { kind: 'flat', label: 'Flat' },
  { kind: 'percent', label: 'Percent' },
];
