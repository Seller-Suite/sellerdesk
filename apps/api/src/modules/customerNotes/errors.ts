export class CustomerNotesError extends Error {
  constructor(readonly kind: 'workspace' | 'forbidden' | 'not_found' | 'invalid') {
    super('Customer notes request refused.');
    this.name = 'CustomerNotesError';
  }
}
