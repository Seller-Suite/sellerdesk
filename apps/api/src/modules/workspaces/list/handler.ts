import {
  API_ERROR_CODES,
  listWorkspacesResponseSchema,
  type WorkspaceListItem,
} from '@repo/contracts';
import type { Context } from 'hono';

import type { AuthContext } from '../../../middleware/types';
import { jsonError } from '../../../middleware/utils';
import { WORKSPACE_LIST_MESSAGES } from './constants';
import { WorkspaceListActorGoneError } from './listWorkspaces';

/**
 * Builds the GET handler for the workspace list. It runs after requireAuth, so the session user is already verified; the
 * reader then re-checks that account in its own snapshot. A vanished account answers 401, never an empty list, and the body
 * is validated against the public contract before it leaves, so a malformed row fails closed with a generic 500.
 */
export function createWorkspaceListHandler(
  listWorkspaces: (userId: string) => Promise<WorkspaceListItem[]>
) {
  return async (c: Context<AuthContext>) => {
    try {
      const workspaces = await listWorkspaces(c.get('user').id);
      return c.json(listWorkspacesResponseSchema.parse({ workspaces }), 200);
    } catch (error) {
      if (error instanceof WorkspaceListActorGoneError) {
        return jsonError(
          c,
          401,
          API_ERROR_CODES.UNAUTHORIZED,
          WORKSPACE_LIST_MESSAGES.ACCOUNT_GONE
        );
      }
      throw error;
    }
  };
}
