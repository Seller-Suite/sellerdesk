import { STOCK_HISTORY_CURSOR_MESSAGE } from '@repo/contracts';

/** Shape of a workspace or member id; anything else cannot match a row. */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Path segments under a workspace for the inventory module. */
export const INVENTORY_ROUTE_SEGMENTS = {
  INVENTORY: 'inventory',
  STOCK_MOVEMENTS: 'stock-movements',
} as const;

export const STOCK_HISTORY_MESSAGES = {
  VALIDATION_FAILED: 'Check the stock history filters.',
  INVALID_CURSOR: STOCK_HISTORY_CURSOR_MESSAGE,
  FORBIDDEN: 'You cannot do that in this workspace.',
} as const;

/** Domain tag and version of the page token; bumping the version makes every older token invalid. */
export const CURSOR_DOMAIN = 'sellerdesk.stock-history.cursor';
export const CURSOR_VERSION = 1;

/** Hex characters of the integrity tag kept in a token (128 bits of a SHA-256). */
export const MAC_HEX_LENGTH = 32;

/** The decoded shape of a token: version, anchor time in epoch milliseconds, anchor id, integrity tag. */
export const CURSOR_TOKEN_PATTERN =
  /^(\d{1,3})\|(\d{1,15})\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\|([0-9a-f]{32})$/;
