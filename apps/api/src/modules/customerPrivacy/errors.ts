/** Why a privacy read was refused; both kinds are safe to show and never name a record. */
export type CustomerPrivacyErrorKind = 'forbidden' | 'not_found';

/** A refused customer privacy read, mapped to 403 or 404 by the routes. */
export class CustomerPrivacyRequestError extends Error {
  readonly kind: CustomerPrivacyErrorKind;

  constructor(kind: CustomerPrivacyErrorKind) {
    super(kind);
    this.name = 'CustomerPrivacyRequestError';
    this.kind = kind;
  }
}
