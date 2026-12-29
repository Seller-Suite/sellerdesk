/** Why a product request was refused; the future route turns each kind into one error envelope. */
export type ProductRequestErrorKind =
  | 'validation_failed'
  | 'forbidden'
  | 'sku_conflict'
  | 'idempotency_conflict'
  | 'not_found'
  | 'stock_conflict';

export class ProductRequestError extends Error {
  readonly kind: ProductRequestErrorKind;
  readonly fields?: Record<string, string>;

  /** Records the refusal kind and, for validation and conflict errors, the offending field paths. */
  constructor(kind: ProductRequestErrorKind, fields?: Record<string, string>) {
    super(kind);
    this.name = 'ProductRequestError';
    this.kind = kind;
    this.fields = fields;
  }
}
