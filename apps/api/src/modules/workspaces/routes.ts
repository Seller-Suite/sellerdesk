import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  createWorkspaceInputSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
} from '@repo/contracts';
import { Hono } from 'hono';

import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_MESSAGES } from './constants';
import type { WorkspacesDependencies } from './types';

/** Serves the workspace selector, workspace creation and the member list; every route needs a signed-in session, and a verified email is not required (D-65). */
export function createWorkspaceRoutes({
  getSessionUser,
  findMembership,
  listWorkspaces,
  createWorkspace,
  listMembers,
}: WorkspacesDependencies) {
  return new Hono<WorkspaceContext>()
    .use('*', requireAuth(getSessionUser))
    .get('/', async (c) => c.json({ workspaces: await listWorkspaces(c.get('user').id) }))
    .post(
      '/',
      requireJsonBody,
      zValidator('json', createWorkspaceInputSchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            WORKSPACES_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        const idempotencyKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
        if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            WORKSPACES_MESSAGES.INVALID_IDEMPOTENCY_KEY
          );
        }
        const result = await createWorkspace({
          user: c.get('user'),
          ...c.req.valid('json'),
          idempotencyKey,
        });

        if (result.status === 'limit_reached') {
          // The limit's key, limit and current count tell the client which plan limit refused the create.
          return jsonError(
            c,
            403,
            API_ERROR_CODES.PLAN_LIMIT_REACHED,
            WORKSPACES_MESSAGES.LIMIT_REACHED,
            undefined,
            { limitKey: result.limitKey, limit: result.limit, current: result.current }
          );
        }
        return c.json({ workspace: result.workspace }, result.replayed ? 200 : 201);
      }
    )
    .get(
      '/:workspaceId/members',
      requireWorkspace(findMembership),
      requirePermission('members.view'),
      async (c) => c.json({ members: await listMembers(c.get('workspace').workspaceId) })
    );
}
