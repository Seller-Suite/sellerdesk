/** Seller-entered history window as UTC calendar dates (YYYY-MM-DD); both ends are optional. */
export type StockHistoryDateDraft = { fromDate: string; toDate: string };

/** A validated window as the server's inclusive-start, exclusive-end instants. */
export type StockHistoryWindow = { from?: string; to?: string };

export type StockHistoryDateParse =
  { valid: true; window: StockHistoryWindow } | { valid: false; message: string };
