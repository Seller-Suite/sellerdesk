/** Why a directory read was refused; the route turns each kind into one error envelope. */
export type CustomerDirectoryErrorKind = 'validation_failed' | 'forbidden' | 'not_found';

/** A refused directory read whose message carries no customer data. */
export class CustomerDirectoryError extends Error {
  readonly kind: CustomerDirectoryErrorKind;

  constructor(kind: CustomerDirectoryErrorKind) {
    super(kind);
    this.name = 'CustomerDirectoryError';
    this.kind = kind;
  }
}
