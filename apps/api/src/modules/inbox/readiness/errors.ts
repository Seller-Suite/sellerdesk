/** A readiness read the actor may no longer make; it carries no detail, so nothing about the data can leak. */
export class ReceiptHealthRequestError extends Error {
  constructor() {
    super('receipt_health_forbidden');
    this.name = 'ReceiptHealthRequestError';
  }
}
