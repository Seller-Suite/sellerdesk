import {
  AssignmentResponseMismatchError,
  changeConversationAssignment,
  getConversationAssignment,
  listAssignableMembers,
  type ApiClient,
  type InboxAssignmentClient,
} from '@repo/api-client';

import { AssignmentResponseMismatch } from './errors';
import type { InboxAssignmentApi } from './types';

// Runs one client call and turns the client's mismatch error into the sheet's own, so the sheet can tell a misrouted answer apart.
async function translateMismatch<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof AssignmentResponseMismatchError) throw new AssignmentResponseMismatch();
    throw error;
  }
}

// Binds the typed API clients to the calls the assignment sheet makes.
// Once the assignment routes are part of the main API type, one client can serve both parameters.
export function createInboxAssignmentApi(
  apiClient: ApiClient,
  assignmentClient: InboxAssignmentClient
): InboxAssignmentApi {
  return {
    getAssignment: (scope, options) =>
      translateMismatch(() => getConversationAssignment(assignmentClient, scope, options)),
    listAssignableMembers: (workspaceId, options) =>
      listAssignableMembers(apiClient, workspaceId, options),
    changeAssignment: (scope, input) =>
      translateMismatch(() => changeConversationAssignment(assignmentClient, scope, input)),
  };
}
