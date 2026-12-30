import { z } from 'zod';

import { ChannelType } from './enums';
import { ORDER_CURRENCIES, ORDER_STATUSES } from './orders/constants';

/** Customer directory limits. Search terms and cursors travel only in a POST body, never in a URL. */
export const CUSTOMER_DIRECTORY_SEARCH_MIN = 3;
export const CUSTOMER_DIRECTORY_SEARCH_MAX = 120;
export const CUSTOMER_DIRECTORY_NAME_MAX = 120;
export const CUSTOMER_DIRECTORY_TAG_MAX = 40;
export const CUSTOMER_DIRECTORY_PAGE_SIZE = 20;
export const CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT = 5;
export const CUSTOMER_DIRECTORY_TAGS_LIMIT = 50;
/**
 * The cursor is base64url of 16 id bytes plus the last name's UTF-8 bytes. A name is at most 120 code points,
 * and a code point is at most 4 UTF-8 bytes, so a cursor is at most ceil((16 + 480) * 4 / 3) = 662 characters.
 */
export const CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH = 700;

/** Counts Unicode code points, which is what the database's char_length counts, not UTF-16 units. */
export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

/** A string of 1..max code points, matching the database's char_length limits (an emoji counts once). */
function boundedCodePoints(min: number, max: number) {
  return z
    .string()
    .refine((value) => countCodePoints(value) >= min && countCodePoints(value) <= max);
}

/** The route segment under /api/workspaces/:workspaceId. */
export const CUSTOMER_DIRECTORY_ROUTE = 'customers';

/** Private, explicit search plus an opaque keyset cursor; omit `search` to list from the start. */
export const customerDirectoryListBodySchema = z.strictObject({
  search: z
    .string()
    .refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), {
      message: 'Control characters are not allowed.',
    })
    .trim()
    .refine(
      (value) =>
        countCodePoints(value) >= CUSTOMER_DIRECTORY_SEARCH_MIN &&
        countCodePoints(value) <= CUSTOMER_DIRECTORY_SEARCH_MAX,
      { message: 'Search must be 3 to 120 characters.' }
    )
    .optional(),
  cursor: z
    .string()
    .min(1)
    .max(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});

/** Identifies a customer without a full phone number, email or address. */
export const customerDirectoryItemSchema = z.strictObject({
  customerId: z.uuid(),
  displayName: boundedCodePoints(1, CUSTOMER_DIRECTORY_NAME_MAX),
  phoneLast4: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullable(),
});

/** One stable page ordered by name then id; `nextCursor` is null on the last page. */
export const customerDirectoryListResponseSchema = z.strictObject({
  items: z.array(customerDirectoryItemSchema).max(CUSTOMER_DIRECTORY_PAGE_SIZE),
  nextCursor: z
    .string()
    .min(1)
    .max(CUSTOMER_DIRECTORY_CURSOR_MAX_LENGTH)
    .regex(/^[A-Za-z0-9_-]+$/)
    .nullable(),
});

const minorUnits = z.number().int().nonnegative().safe();

/** One recent order, in the server's integer minor units. */
export const customerDirectoryOrderSchema = z.strictObject({
  orderId: z.uuid(),
  orderNumber: z.string().min(1).max(32),
  status: z.enum(ORDER_STATUSES),
  placedAt: z.iso.datetime(),
  totalMinor: minorUnits,
  currency: z.enum(ORDER_CURRENCIES),
});

/**
 * Order totals for one customer. `totalSpentMinor` is the value of the customer's non-cancelled orders,
 * not payments received. There is deliberately no customer-level outstanding balance.
 */
export const customerDirectoryOrdersSchema = z.strictObject({
  totalOrders: z.number().int().nonnegative().safe(),
  totalSpentMinor: minorUnits,
  currency: z.enum(ORDER_CURRENCIES),
  recent: z.array(customerDirectoryOrderSchema).max(CUSTOMER_DIRECTORY_RECENT_ORDERS_LIMIT),
});

/** Read-only customer profile. `orders` is null unless the caller may also read orders. */
export const customerDirectoryDetailSchema = customerDirectoryItemSchema.extend({
  channels: z.array(z.enum(ChannelType)).max(Object.values(ChannelType).length),
  customerSince: z.iso.datetime(),
  tags: z
    .array(boundedCodePoints(1, CUSTOMER_DIRECTORY_TAG_MAX))
    .max(CUSTOMER_DIRECTORY_TAGS_LIMIT),
  orders: customerDirectoryOrdersSchema.nullable(),
});

export type CustomerDirectoryListBody = z.infer<typeof customerDirectoryListBodySchema>;
export type CustomerDirectoryItem = z.infer<typeof customerDirectoryItemSchema>;
export type CustomerDirectoryListResponse = z.infer<typeof customerDirectoryListResponseSchema>;
export type CustomerDirectoryOrder = z.infer<typeof customerDirectoryOrderSchema>;
export type CustomerDirectoryOrders = z.infer<typeof customerDirectoryOrdersSchema>;
export type CustomerDirectoryDetail = z.infer<typeof customerDirectoryDetailSchema>;
