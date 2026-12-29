/** Why an order request was refused; the route turns each into one error envelope. */
export type OrderRequestErrorKind =
  'validation_failed' | 'forbidden' | 'idempotency_conflict' | 'not_found' | 'version_conflict';

/** A refused order request with optional per-field messages, safe to return to the caller. */
export class OrderRequestError extends Error {
  readonly kind: OrderRequestErrorKind;
  readonly fields?: Record<string, string>;

  constructor(kind: OrderRequestErrorKind, fields?: Record<string, string>) {
    super(kind);
    this.name = 'OrderRequestError';
    this.kind = kind;
    this.fields = fields;
  }
}
