export class CustomerTagError extends Error {
  /** Stable safe kind; never expose tag names or SQL errors in refusals. */
  constructor(readonly kind: 'forbidden' | 'not_found' | 'validation_failed' | 'version_conflict') {
    super(kind);
    this.name = 'CustomerTagError';
  }
}
