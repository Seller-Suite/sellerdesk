/** The refusals the assignment service reports; the route layer maps each to an HTTP status. */
export type AssignmentErrorCode =
  'not_found' | 'actor_unavailable' | 'assignee_unavailable' | 'conflict';

/** A domain refusal from the assignment service; `currentRevision` accompanies a conflict so clients can resynchronise. */
export class AssignmentError extends Error {
  readonly code: AssignmentErrorCode;
  readonly currentRevision?: number;

  constructor(code: AssignmentErrorCode, currentRevision?: number) {
    super(code);
    this.name = 'AssignmentError';
    this.code = code;
    this.currentRevision = currentRevision;
  }
}
