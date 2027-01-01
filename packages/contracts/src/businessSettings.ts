import { z } from 'zod';

import { emailAddressSchema } from './auth';
import { BUSINESS_CATEGORY_MAX_LENGTH } from './businessCategories';
import { ORDER_CURRENCIES } from './orders/constants';
import {
  BUSINESS_DESCRIPTION_MAX_LENGTH,
  BUSINESS_TAX_ID_MAX_LENGTH,
  BUSINESS_WEBSITE_MAX_LENGTH,
  CATEGORY_MESSAGE,
  CATEGORY_TOO_LONG_MESSAGE,
  WEBSITE_URL_MESSAGE,
  WEBSITE_URL_PATTERN,
} from './workspaceDetails';

/** Longest business name accepted; matches the database check on `workspaces.name`. */
export const BUSINESS_NAME_MAX_LENGTH = 120;

/** Fields the seller may change here. Country and currency are shown but never accepted, see `BUSINESS_SETTINGS_LOCKED_FIELDS`. */
export const BUSINESS_SETTINGS_EDITABLE_FIELDS = [
  'name',
  'timezone',
  'category',
  'description',
  'websiteUrl',
  'taxId',
  'companyEmail',
] as const;
export type BusinessSettingsEditableField = (typeof BUSINESS_SETTINGS_EDITABLE_FIELDS)[number];

/**
 * Fields that stay read-only after onboarding. No product rule yet says when a workspace may change
 * its country or currency once orders and catalog prices exist, so the API refuses both.
 */
export const BUSINESS_SETTINGS_LOCKED_FIELDS = ['country', 'currency'] as const;
export type BusinessSettingsLockedField = (typeof BUSINESS_SETTINGS_LOCKED_FIELDS)[number];

export const BUSINESS_NAME_MESSAGE = 'Enter a business name.';
export const BUSINESS_NAME_TOO_LONG_MESSAGE = `Use ${BUSINESS_NAME_MAX_LENGTH} characters or fewer.`;
export const TIMEZONE_MESSAGE = 'Choose a valid timezone.';
export const NO_CHANGES_MESSAGE = 'Change at least one field.';
export const SETTINGS_VERSION_MESSAGE = 'Reload the settings and try again.';

/** The edit token: the settings' last update time as an ISO string with milliseconds and a Z suffix. */
export const BUSINESS_SETTINGS_VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const businessSettingsVersionSchema = z
  .string(SETTINGS_VERSION_MESSAGE)
  .regex(BUSINESS_SETTINGS_VERSION_PATTERN, SETTINGS_VERSION_MESSAGE);

/** Reports whether a string is a timezone name the runtime knows, such as Asia/Kolkata. */
function isKnownTimezone(value: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Treats a blank string as "clear this optional field", so an emptied form input is not an error. */
function clearableField<Schema extends z.ZodType>(schema: Schema) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    schema.nullable()
  );
}

/**
 * The body of PATCH /api/workspaces/:workspaceId/business-settings. `expectedVersion` is the version
 * the seller last saw; a field left out stays as it is, and a blank or null optional field is cleared.
 * Unknown keys, including country, currency and any tax rate, are rejected.
 */
export const updateBusinessSettingsInputSchema = z
  .strictObject({
    expectedVersion: businessSettingsVersionSchema,
    /** Optional narrowing assertion for clients that hold a current actor receipt; never grants permission. */
    expectedMemberId: z.uuid().optional(),
    name: z
      .string(BUSINESS_NAME_MESSAGE)
      .trim()
      .min(1, BUSINESS_NAME_MESSAGE)
      .max(BUSINESS_NAME_MAX_LENGTH, BUSINESS_NAME_TOO_LONG_MESSAGE)
      .optional(),
    timezone: z
      .string(TIMEZONE_MESSAGE)
      .trim()
      .refine(isKnownTimezone, TIMEZONE_MESSAGE)
      .optional(),
    category: z
      .string(CATEGORY_MESSAGE)
      .trim()
      .min(1, CATEGORY_MESSAGE)
      .max(BUSINESS_CATEGORY_MAX_LENGTH, CATEGORY_TOO_LONG_MESSAGE)
      .optional(),
    description: clearableField(
      z.string().trim().min(1).max(BUSINESS_DESCRIPTION_MAX_LENGTH)
    ).optional(),
    websiteUrl: clearableField(
      z
        .string()
        .trim()
        .max(BUSINESS_WEBSITE_MAX_LENGTH)
        .regex(WEBSITE_URL_PATTERN, WEBSITE_URL_MESSAGE)
        .pipe(z.url(WEBSITE_URL_MESSAGE))
    ).optional(),
    taxId: clearableField(z.string().trim().min(1).max(BUSINESS_TAX_ID_MAX_LENGTH)).optional(),
    companyEmail: clearableField(emailAddressSchema).optional(),
  })
  .refine(
    (input) => BUSINESS_SETTINGS_EDITABLE_FIELDS.some((field) => input[field] !== undefined),
    { message: NO_CHANGES_MESSAGE }
  );
export type UpdateBusinessSettingsInput = z.infer<typeof updateBusinessSettingsInputSchema>;
/** What a client sends before the server trims and normalizes it. */
export type UpdateBusinessSettingsRequest = z.input<typeof updateBusinessSettingsInputSchema>;

/**
 * Plain facts about the profile, never a verdict on tax or invoice validity (no GST rule is approved).
 * `orderCurrencySupported` says whether orders can be created in the workspace currency today.
 */
export const businessSettingsReadinessSchema = z.object({
  orderCurrencySupported: z.boolean(),
  taxIdProvided: z.boolean(),
  companyEmailProvided: z.boolean(),
});
export type BusinessSettingsReadiness = z.infer<typeof businessSettingsReadinessSchema>;

/** Derives the readiness facts from the stored profile. */
export function buildBusinessSettingsReadiness(profile: {
  currency: string;
  taxId: string | null;
  companyEmail: string | null;
}): BusinessSettingsReadiness {
  return {
    orderCurrencySupported: ORDER_CURRENCIES.some((currency) => currency === profile.currency),
    taxIdProvided: profile.taxId !== null,
    companyEmailProvided: profile.companyEmail !== null,
  };
}

/** The business settings as the seller sees them. Only callers holding `workspace.settings` ever receive this. */
export const businessSettingsSchema = z.object({
  workspaceId: z.uuid(),
  name: z.string().min(1),
  timezone: z.string().min(1),
  category: z.string().min(1),
  country: z.string().length(2),
  currency: z.string().length(3),
  description: z.string().nullable(),
  websiteUrl: z.string().nullable(),
  taxId: z.string().nullable(),
  companyEmail: z.string().nullable(),
  version: businessSettingsVersionSchema,
  lockedFields: z.array(z.enum(BUSINESS_SETTINGS_LOCKED_FIELDS)),
  readiness: businessSettingsReadinessSchema,
});
export type BusinessSettings = z.infer<typeof businessSettingsSchema>;

/** The body of GET and of a successful PATCH on the business settings route. */
export const businessSettingsResponseSchema = z.object({
  settings: businessSettingsSchema,
  /** Server-attested authorized member. Optional for older clients/servers; strict consumers require it. */
  actorMemberId: z.uuid().optional(),
});
export type BusinessSettingsResponse = z.infer<typeof businessSettingsResponseSchema>;

/**
 * What an audit row for a settings change may hold: the names of the changed fields and the two
 * versions, never a value (the tax ID and company email are personal or business data).
 */
export const businessSettingsAuditMetadataSchema = z.strictObject({
  changedFields: z.array(z.enum(BUSINESS_SETTINGS_EDITABLE_FIELDS)).min(1),
  fromVersion: businessSettingsVersionSchema,
  toVersion: businessSettingsVersionSchema,
});
export type BusinessSettingsAuditMetadata = z.infer<typeof businessSettingsAuditMetadataSchema>;
