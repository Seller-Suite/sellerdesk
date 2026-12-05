import { z } from 'zod';

import { emailAddressSchema } from './auth';
import { BusinessCategory } from './enums';

/** Longest values accepted for the optional business details (match the database checks). */
export const BUSINESS_DESCRIPTION_MAX_LENGTH = 1000;
export const BUSINESS_WEBSITE_MAX_LENGTH = 2048;
export const BUSINESS_TAX_ID_MAX_LENGTH = 50;

/** Database check patterns, shared so the API contract and the table stay in step. */
export const COUNTRY_CODE_PATTERN = /^[A-Z]{2}$/;
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
export const WEBSITE_URL_PATTERN = /^https?:\/\/\S+$/;
export const COMPANY_EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;

/** Defaults for a workspace whose seller did not choose otherwise; SellerDesk launches in India with INR. */
export const DEFAULT_BUSINESS_COUNTRY = 'IN';
export const DEFAULT_BUSINESS_CURRENCY = 'INR';
export const DEFAULT_BUSINESS_CATEGORY = BusinessCategory.OTHER;

export const COUNTRY_CODE_MESSAGE = 'Choose a valid country.';
export const CURRENCY_CODE_MESSAGE = 'Choose a valid currency.';
export const WEBSITE_URL_MESSAGE = 'Enter a website address starting with http:// or https://.';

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
  category: z.enum(BusinessCategory, 'Choose a business category.'),
  country: z.string().trim().toUpperCase().regex(COUNTRY_CODE_PATTERN, COUNTRY_CODE_MESSAGE),
  currency: z.string().trim().toUpperCase().regex(CURRENCY_CODE_PATTERN, CURRENCY_CODE_MESSAGE),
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
