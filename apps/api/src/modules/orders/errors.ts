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

/** Why a bound read was refused: the session ended (401), actor no longer exists (404), or current role lacks permission (403). */
export class OrderReadAccessError extends Error {
  readonly kind: 'unauthorized' | 'workspace_not_found' | 'forbidden';

  constructor(kind: 'unauthorized' | 'workspace_not_found' | 'forbidden') {
    super(kind);
    this.name = 'OrderReadAccessError';
    this.kind = kind;
  }
}
