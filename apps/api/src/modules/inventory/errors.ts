/** Why a stock history request was refused. */
export type StockHistoryRequestErrorKind = 'forbidden' | 'validation_failed';

/** A refused stock history request with optional per-field messages, safe to return to the caller. */
export class StockHistoryRequestError extends Error {
  readonly kind: StockHistoryRequestErrorKind;
  readonly fields?: Record<string, string>;

  constructor(kind: StockHistoryRequestErrorKind, fields?: Record<string, string>) {
    super(kind);
    this.name = 'StockHistoryRequestError';
    this.kind = kind;
    this.fields = fields;
  }
}
