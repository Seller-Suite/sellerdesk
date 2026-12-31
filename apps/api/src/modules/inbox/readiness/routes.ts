import { API_ERROR_CODES, permissionsForRole, receiptHealthSchema } from '@repo/contracts';
import { Hono } from 'hono';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../../middleware/constants';
import { requireAuth } from '../../../middleware/requireAuth';
import { requirePermission } from '../../../middleware/requirePermission';
import { requireWorkspace } from '../../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../../middleware/types';
import { jsonError } from '../../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../../workspaces/constants';
import { READINESS_PERMISSION, READINESS_ROUTE_SEGMENT } from './constants';
import { ReceiptHealthRequestError } from './errors';
import type { ReceiptHealthReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readReceiptHealth: ReceiptHealthReader;
};

/**
 * Mounts the read-only setup readiness route. Auth, membership and permission are route-level so
 * mounting this next to the inbox router never adds a second middleware pass to its routes.
 *
 * The snapshot is bound to the actor the session resolved (user, member, workspace) and the reader
 * re-checks that actor inside its own snapshot. Because the read can be slow, the session and the
 * membership are checked again afterwards, and a changed user, a removed member or a lost permission
 * discards the snapshot instead of returning it. The body is parsed through the contract, names the
 * bound workspace, and every response is private and uncacheable.
 */
export function createReceiptHealthRoutes({
  getSessionUser,
  findMembership,
  readReceiptHealth,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      if (!(error instanceof ReceiptHealthRequestError)) {
        throw error;
      }
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    })
    .get(
      READINESS_ROUTE_SEGMENT,
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission(READINESS_PERMISSION),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const userId = c.get('user').id;
        const snapshot = await readReceiptHealth({ userId, memberId, workspaceId });

        // Authorization is checked again after the read, from a fresh session and membership.
        const freshUser = await getSessionUser(c.req.raw.headers);
        if (freshUser?.id !== userId) {
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        }
        const freshMembership = await findMembership(workspaceId, userId);
        if (freshMembership?.memberId !== memberId) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        }
        if (!permissionsForRole(freshMembership.role).includes(READINESS_PERMISSION)) {
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        }
        return c.json(receiptHealthSchema.parse(snapshot));
      }
    );
}
