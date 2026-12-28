/** Why a ledger request was refused outside the pure payment rules (those throw `OrderDomainError`). */
export type LedgerRequestErrorKind =
  'validation_failed' | 'forbidden' | 'not_found' | 'idempotency_conflict' | 'order_terminal';

/** A refused ledger request with optional per-field messages, safe to return to the caller. */
export class LedgerRequestError extends Error {
  readonly kind: LedgerRequestErrorKind;
  readonly fields?: Record<string, string>;

  constructor(kind: LedgerRequestErrorKind, fields?: Record<string, string>) {
    super(kind);
    this.name = 'LedgerRequestError';
    this.kind = kind;
    this.fields = fields;
  }
}
