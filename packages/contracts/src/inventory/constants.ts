/** Largest page a caller may ask for; the default keeps a screen of history cheap. */
export const STOCK_HISTORY_MAX_LIMIT = 100;
export const STOCK_HISTORY_DEFAULT_LIMIT = 25;

/** Where a movement came from: a seller's manual count correction, or an order's own stock handling. */
export const STOCK_HISTORY_SOURCES = ['manual_adjustment', 'order'] as const;

/** Longest page token the API accepts or issues; the real token is far shorter, so this only bounds hostile input. */
export const STOCK_HISTORY_CURSOR_MAX_LENGTH = 256;

/** A page token is opaque URL-safe text; its content is the server's business. */
export const STOCK_HISTORY_CURSOR_PATTERN = /^[A-Za-z0-9_-]+$/;

export const STOCK_HISTORY_CURSOR_MESSAGE =
  'This page token is not valid. Start again from the first page.';
