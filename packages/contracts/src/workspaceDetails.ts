import { z } from 'zod';

import { emailAddressSchema } from './auth';
import { BUSINESS_CATEGORY_MAX_LENGTH } from './businessCategories';
import { COUNTRIES } from './countries';
import { CURRENCIES } from './currencies';

/** Longest values accepted for the optional business details (match the database checks). */
export const BUSINESS_DESCRIPTION_MAX_LENGTH = 1000;
export const BUSINESS_WEBSITE_MAX_LENGTH = 2048;
export const BUSINESS_TAX_ID_MAX_LENGTH = 50;

/** Database check patterns, shared so the API contract and the table stay in step. */
export const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
export const WEBSITE_URL_PATTERN = /^https?:\/\/\S+$/;
export const COMPANY_EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;

/** Defaults for a workspace whose seller did not choose otherwise; SellerDesk launches in India with INR. The default category lives in businessCategories. */
export const DEFAULT_BUSINESS_COUNTRY = 'IN';
export const DEFAULT_BUSINESS_CURRENCY = 'INR';

export const COUNTRY_CODE_MESSAGE = 'Choose a valid country.';
export const CATEGORY_MESSAGE = 'Enter a business category.';
export const CATEGORY_TOO_LONG_MESSAGE = `Use ${BUSINESS_CATEGORY_MAX_LENGTH} characters or fewer.`;
export const CURRENCY_CODE_MESSAGE = 'Choose a valid currency.';
export const WEBSITE_URL_MESSAGE = 'Enter a website address starting with http:// or https://.';

const COUNTRY_CODES: ReadonlySet<string> = new Set(COUNTRIES.map((country) => country.code));
const CURRENCY_CODES: ReadonlySet<string> = new Set(CURRENCIES.map((currency) => currency.code));

/** Treats a blank string as "not provided", so an untouched optional form field is not an error. */
function optionalField<Schema extends z.ZodType>(schema: Schema) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    schema.optional()
  );
}

/**
 * The business details asked for during onboarding. The business name is the workspace name, so it
 * lives beside these in the create request. Category, country and currency are required; the rest may be left out.
 */
export const workspaceBusinessDetailsSchema = z.object({
  category: z
    .string(CATEGORY_MESSAGE)
    .trim()
    .min(1, CATEGORY_MESSAGE)
    .max(BUSINESS_CATEGORY_MAX_LENGTH, CATEGORY_TOO_LONG_MESSAGE),
  country: z
    .string(COUNTRY_CODE_MESSAGE)
    .trim()
    .toUpperCase()
    .regex(COUNTRY_CODE_PATTERN, COUNTRY_CODE_MESSAGE)
    .refine((code) => COUNTRY_CODES.has(code), COUNTRY_CODE_MESSAGE),
  currency: z
    .string(CURRENCY_CODE_MESSAGE)
    .trim()
    .toUpperCase()
    .regex(CURRENCY_CODE_PATTERN, CURRENCY_CODE_MESSAGE)
    .refine((code) => CURRENCY_CODES.has(code), CURRENCY_CODE_MESSAGE),
  description: optionalField(z.string().trim().min(1).max(BUSINESS_DESCRIPTION_MAX_LENGTH)),
  websiteUrl: optionalField(
    z
      .string()
      .trim()
      .max(BUSINESS_WEBSITE_MAX_LENGTH)
      .regex(WEBSITE_URL_PATTERN, WEBSITE_URL_MESSAGE)
      .pipe(z.url(WEBSITE_URL_MESSAGE))
  ),
  taxId: optionalField(z.string().trim().min(1).max(BUSINESS_TAX_ID_MAX_LENGTH)),
  companyEmail: optionalField(emailAddressSchema),
});
export type WorkspaceBusinessDetails = z.infer<typeof workspaceBusinessDetailsSchema>;
