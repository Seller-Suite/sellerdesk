/** A refusal the segmentation routes map to a typed, non-leaking HTTP error. */
export class CustomerSegmentError extends Error {
  constructor(readonly kind: 'forbidden' | 'not_found' | 'validation_failed') {
    super(kind);
    this.name = 'CustomerSegmentError';
  }
}
