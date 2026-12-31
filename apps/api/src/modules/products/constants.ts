import type { Permission } from '@repo/contracts';

/** The one permission every catalog read needs, checked against the member's current stored role. */
export const CATALOG_READ_PERMISSION: Permission = 'products.read';

/** A catalog page and its actor check are read in one read-only repeatable-read snapshot, so they share a point in time. */
export const CATALOG_READ_SNAPSHOT = {
  isolationLevel: 'repeatable read',
  accessMode: 'read only',
} as const;

export const DEFAULT_PAGE_SIZE = 25;
