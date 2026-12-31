/** The refusals the attachment module reports; the route layer maps each to an HTTP status. */
export type AttachmentErrorCode = 'attachment_not_found' | 'attachment_unavailable';

/** A domain refusal from the attachment module. The message is the code, so no key, path or URL can leak through it. */
export class AttachmentError extends Error {
  readonly code: AttachmentErrorCode;

  constructor(code: AttachmentErrorCode) {
    super(code);
    this.name = 'AttachmentError';
    this.code = code;
  }
}
