export const STOCK_HISTORY_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const STOCK_HISTORY_DATE_FORMAT_MESSAGE =
  'Enter dates as YYYY-MM-DD, from year 0001 onward.';
export const STOCK_HISTORY_DATE_ORDER_MESSAGE = 'The from date must not be after the to date.';
export const STOCK_HISTORY_DATE_NOTE =
  'Dates are UTC calendar days. The to date is included. Movement times below are shown in local time.';
export const EMPTY_STOCK_HISTORY_WINDOW = {} as const;
export const MILLISECONDS_PER_DAY = 86_400_000;
