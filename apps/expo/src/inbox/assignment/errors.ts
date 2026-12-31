/** Thrown instead of sending or accepting a request that no longer belongs to the committed sheet; it is never shown or cached. */
export class StaleAssignmentRequest extends Error {
  constructor() {
    super('The assignment request is no longer current.');
    this.name = 'StaleAssignmentRequest';
  }
}

/** Thrown when the server's answer to a change does not match the request that was sent; nothing from it is cached or reported. */
export class AssignmentResponseMismatch extends Error {
  constructor() {
    super('The assignment response did not match the request.');
    this.name = 'AssignmentResponseMismatch';
  }
}
