import { ApiError } from '@repo/api-client';

/** Thrown inside a read that was retired by a user, client or readiness change, so its answer is dropped and never cached or shown. */
export class StaleWorkspaceListError extends Error {
  constructor() {
    super('The workspace list read was retired.');
    this.name = 'StaleWorkspaceListError';
  }
}

/** Tells whether the server refused the session (401) or the account (403), as opposed to a failure that may pass. */
export function isWorkspaceListRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

/** What a refetch handed out by a retired visit answers with instead of reading: nothing is sent and no list is returned. */
export function createRetiredRefetchResult() {
  return { data: undefined, error: new StaleWorkspaceListError(), status: 'error' as const };
}
