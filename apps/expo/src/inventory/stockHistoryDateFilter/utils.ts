import { stockHistoryQuerySchema } from '@repo/contracts';

import {
  MILLISECONDS_PER_DAY,
  STOCK_HISTORY_DATE_FORMAT_MESSAGE,
  STOCK_HISTORY_DATE_ORDER_MESSAGE,
  STOCK_HISTORY_DATE_PATTERN,
} from './constants';
import type { StockHistoryDateDraft, StockHistoryDateParse, StockHistoryWindow } from './types';

/** Returns the UTC start-of-day millisecond for a real calendar date, or undefined when it does not exist. */
function parseUtcDay(value: string): number | undefined {
  if (!STOCK_HISTORY_DATE_PATTERN.test(value) || value.startsWith('0000-')) return undefined;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(time)) return undefined;
  // Date.parse rolls some invalid days (for example 02-30) forward; only exact round trips are real dates.
  return new Date(time).toISOString().startsWith(value) ? time : undefined;
}

/** Converts inclusive UTC dates to the half-open instant window and validates it with the shared query schema. */
export function parseStockHistoryDates(draft: StockHistoryDateDraft): StockHistoryDateParse {
  const fromDate = draft.fromDate.trim();
  const toDate = draft.toDate.trim();
  const fromMs = fromDate ? parseUtcDay(fromDate) : undefined;
  const toDayMs = toDate ? parseUtcDay(toDate) : undefined;
  if ((fromDate && fromMs === undefined) || (toDate && toDayMs === undefined))
    return { valid: false, message: STOCK_HISTORY_DATE_FORMAT_MESSAGE };
  if (fromMs !== undefined && toDayMs !== undefined && fromMs > toDayMs)
    return { valid: false, message: STOCK_HISTORY_DATE_ORDER_MESSAGE };
  const window: StockHistoryWindow = {
    ...(fromMs !== undefined ? { from: new Date(fromMs).toISOString() } : {}),
    ...(toDayMs !== undefined
      ? { to: new Date(toDayMs + MILLISECONDS_PER_DAY).toISOString() }
      : {}),
  };
  const checked = stockHistoryQuerySchema.safeParse(window);
  return checked.success
    ? { valid: true, window }
    : { valid: false, message: STOCK_HISTORY_DATE_FORMAT_MESSAGE };
}

/** True when a movement's recorded instant lies inside the half-open window the server was asked for. */
export function isWithinStockHistoryWindow(
  occurredAt: string,
  window: StockHistoryWindow
): boolean {
  const time = Date.parse(occurredAt);
  if (Number.isNaN(time)) return false;
  if (window.from !== undefined && time < Date.parse(window.from)) return false;
  if (window.to !== undefined && time >= Date.parse(window.to)) return false;
  return true;
}
