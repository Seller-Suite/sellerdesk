import {
  BUSINESS_SETTINGS_LOCKED_FIELDS,
  buildBusinessSettingsReadiness,
  type BusinessSettings,
} from '@repo/contracts';
import type { workspaces } from '@repo/database';
import { sql, type SQL } from 'drizzle-orm';

/** SQL for the edit token: the row's `updated_at` cut to milliseconds, as an ISO string a JavaScript client can echo back exactly. */
export function versionTokenSql(updatedAt: typeof workspaces.updatedAt): SQL<string> {
  return sql<string>`to_char(date_trunc('milliseconds', ${updatedAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** The stored columns a settings response is built from. */
export type BusinessSettingsRow = {
  id: string;
  name: string;
  timezone: string;
  businessCategory: string;
  country: string;
  currency: string;
  description: string | null;
  websiteUrl: string | null;
  taxId: string | null;
  companyEmail: string | null;
  version: string;
};

/** Builds the settings response for one stored row; the readiness facts are derived, never stored. */
export function toBusinessSettings(row: BusinessSettingsRow): BusinessSettings {
  return {
    workspaceId: row.id,
    name: row.name,
    timezone: row.timezone,
    category: row.businessCategory,
    country: row.country,
    currency: row.currency,
    description: row.description,
    websiteUrl: row.websiteUrl,
    taxId: row.taxId,
    companyEmail: row.companyEmail,
    version: row.version,
    lockedFields: [...BUSINESS_SETTINGS_LOCKED_FIELDS],
    readiness: buildBusinessSettingsReadiness(row),
  };
}
