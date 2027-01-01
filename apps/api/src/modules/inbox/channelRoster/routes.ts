import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  inboxChannelRosterPageSchema,
  inboxChannelRosterQuerySchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { z } from 'zod';
import { EXPECTED_MEMBER_HEADER } from '../constants';
import { Hono, type MiddlewareHandler } from 'hono';
import { requireAuth } from '../../../middleware/requireAuth';
import { requirePermission } from '../../../middleware/requirePermission';
import { requireWorkspace } from '../../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../../middleware/types';
import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../../middleware/constants';
import { jsonError } from '../../../middleware/utils';
import { listChannelRoster } from './queries';
import { parseChannelRosterCursor } from './utils';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
};

// Marks every answer, refusals included, as private and uncacheable before authentication runs.
const noStoreBeforeAuth: MiddlewareHandler = async (c, next) => {
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
  return next();
};

// Any input mistake is the same generic 422; the cause is never echoed.
function rejectInvalidQuery(result: { success: boolean }) {
  if (!result.success) throw new Error('validation_failed');
}

/**
 * The read-only channel roster, GET /channels under `/api/workspaces/:workspaceId/inbox`. It has no base path of its own: mount it
 * on the inbox routes (or under that prefix in a test). Every guard is on the route itself, so mounting it adds no middleware to a
 * sibling route.
 */
export function createInboxChannelRosterRoutes({
  db,
  getSessionUser,
  findMembership,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .onError((error, c) => {
      switch (error.message) {
        case 'forbidden':
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        case 'workspace_not_found':
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        case 'validation_failed':
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        default:
          throw error;
      }
    })
    .get(
      '/channels',
      noStoreBeforeAuth,
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      async (c, next) => {
        const expected = c.req.header(EXPECTED_MEMBER_HEADER);
        if (
          expected !== undefined &&
          (!z.uuid().safeParse(expected).success ||
            expected.toLowerCase() !== c.get('workspace').memberId.toLowerCase())
        )
          throw new Error('workspace_not_found');
        return next();
      },
      zValidator('query', inboxChannelRosterQuerySchema, rejectInvalidQuery),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const { limit, cursor } = c.req.valid('query');
        // The cursor must be a position this route issued.
        const after = cursor ? parseChannelRosterCursor(cursor) : undefined;
        if (after === null) throw new Error('validation_failed');
        const page = await listChannelRoster(
          workspaceId,
          db,
          { memberId, actorUserId: c.get('user').id, permissions },
          { limit, after }
        );
        return c.json(inboxChannelRosterPageSchema.parse({ workspaceId, ...page }));
      }
    );
}
