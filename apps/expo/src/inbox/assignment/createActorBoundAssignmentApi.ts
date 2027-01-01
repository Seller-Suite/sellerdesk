import {
  ApiError,
  AssignmentAttemptRetiredError,
  AssignmentResponseMismatchError,
  changeActorBoundAssignment,
  getActorBoundAssignment,
  listActorBoundAssignmentMembers,
  type ActorBoundAssignmentAttempt,
} from '@repo/api-client';

import { AssignmentResponseMismatch, StaleAssignmentRequest } from './errors';
import type { InboxAssignmentApi } from './types';

/** Connect the existing sheet to the exact owned assignment opening and original transport. */
export function createActorBoundAssignmentApi(
  attempt: ActorBoundAssignmentAttempt,
  lifetime: AbortSignal,
  refuse: () => void
): InboxAssignmentApi {
  async function request<T>(call: (signal: AbortSignal) => Promise<T>, external?: AbortSignal) {
    if (!attempt.isCurrent() || lifetime.aborted || external?.aborted)
      throw new StaleAssignmentRequest();
    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.addEventListener('abort', abort, { once: true });
    external?.addEventListener('abort', abort, { once: true });
    if (lifetime.aborted || external?.aborted) abort();
    try {
      if (controller.signal.aborted || !attempt.isCurrent()) throw new StaleAssignmentRequest();
      const value = await call(controller.signal);
      if (controller.signal.aborted || !attempt.isCurrent()) throw new StaleAssignmentRequest();
      return value;
    } catch (error) {
      // The typed transport discards retired bodies but preserves concrete refusal statuses;
      // latch them even if a temporary connectivity/session gap retired the request's proof.
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) refuse();
      if (error instanceof AssignmentAttemptRetiredError) throw new StaleAssignmentRequest();
      if (error instanceof AssignmentResponseMismatchError) throw new AssignmentResponseMismatch();
      throw error;
    } finally {
      lifetime.removeEventListener('abort', abort);
      external?.removeEventListener('abort', abort);
    }
  }
  function sameScope(scope: { workspaceId: string; conversationId: string }) {
    if (
      scope.workspaceId !== attempt.workspaceId ||
      scope.conversationId !== attempt.conversationId
    )
      throw new StaleAssignmentRequest();
  }
  return {
    getAssignment(scope, options) {
      sameScope(scope);
      return request(
        (signal) => getActorBoundAssignment(attempt.client, attempt, { signal }),
        options?.signal
      );
    },
    listAssignableMembers(workspaceId, options) {
      if (workspaceId !== attempt.workspaceId) throw new StaleAssignmentRequest();
      return request(
        (signal) => listActorBoundAssignmentMembers(attempt.client, attempt, { signal }),
        options?.signal
      );
    },
    changeAssignment(scope, input) {
      sameScope(scope);
      return request((signal) =>
        changeActorBoundAssignment(attempt.client, attempt, input, { signal })
      );
    },
  };
}
