import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  createWorkspaceInputSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
} from '@repo/contracts';
import { Hono } from 'hono';

import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_MESSAGES } from './constants';
import { createWorkspaceListHandler } from './list/handler';
import type { WorkspacesDependencies } from './types';
import {
  resolveWorkspaceWriteCapabilities,
  WRITE_GATES_DISABLED,
  type WorkspaceWriteGates,
} from './writeCapabilities';

/** Serves the workspace selector, workspace creation and the member list; every route needs a signed-in session, and a verified email is not required (D-65). */
export function createWorkspaceRoutes({
  getSessionUser,
  findMembership,
  readWriteCapabilitySnapshot,
  listWorkspaces,
  createWorkspace,
  listMembers,
  writeGates = WRITE_GATES_DISABLED,
}: WorkspacesDependencies & { writeGates?: WorkspaceWriteGates }) {
  return new Hono<WorkspaceContext>()
    .use('*', requireAuth(getSessionUser))
    .get('/', createWorkspaceListHandler(listWorkspaces))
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
    .get('/:workspaceId/write-capabilities', requireWorkspace(findMembership), async (c) => {
      // requireAuth already applies private, no-store, including all auth and membership refusals.
      const claimed = c.get('workspace');
      const user = c.get('user');
      // A fresh read, so a rebind, demotion, suspension, removal or currency change since the
      // middleware ran refuses here instead of being advertised from the earlier claim.
      const snapshot = readWriteCapabilitySnapshot
        ? await readWriteCapabilitySnapshot(claimed.workspaceId, user.id)
        : await findMembership(claimed.workspaceId, user.id).then((membership) =>
            membership ? { userId: user.id, workspaceId: claimed.workspaceId, ...membership } : null
          );
      const capabilities = resolveWorkspaceWriteCapabilities(claimed, user, snapshot, writeGates);
      if (!capabilities) {
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      }
      // The original request session may have expired or been revoked while the live snapshot was read.
      // Resolve it again using the original headers; never release capabilities to a different actor.
      const freshUser = await getSessionUser(c.req.raw.headers);
      if (
        !freshUser ||
        typeof freshUser.id !== 'string' ||
        !freshUser.id.trim() ||
        freshUser.id !== user.id
      ) {
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
      }
      return c.json(capabilities);
    })
    .get(
      '/:workspaceId/members',
      requireWorkspace(findMembership),
      requirePermission('members.view'),
      async (c) => c.json({ members: await listMembers(c.get('workspace').workspaceId) })
    );
}
