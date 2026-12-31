import { API_ERROR_CODES } from '@repo/contracts';
import { Hono } from 'hono';

import { requireAuth } from '../../middleware/requireAuth';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { OrderRequestError } from '../orders/errors';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { RETURN_POSITION_MESSAGES, RETURN_POSITION_SEGMENT, UUID_PATTERN } from './constants';
import type { ReturnPositionReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readReturnPosition: ReturnPositionReader;
};

/**
 * Mounts the authenticated, read-only return and restock position of one order. It writes nothing, so it is
 * not behind the order-write gate; the response is private and never cached.
 */
export function createOrderReturnRoutes({
  getSessionUser,
  findMembership,
  readReturnPosition,
}: Dependencies) {
  return (
    new Hono<WorkspaceContext>()
      .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/orders/:orderId`)
      .onError((error, c) => {
        if (!(error instanceof OrderRequestError)) {
          throw error;
        }
        if (error.kind === 'forbidden') {
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, RETURN_POSITION_MESSAGES.FORBIDDEN);
        }
        if (error.kind === 'not_found') {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.NOT_FOUND,
            RETURN_POSITION_MESSAGES.ORDER_NOT_FOUND
          );
        }
        throw error;
      })
      // Set before authentication so every answer, a 401 or a 404 included, is private and uncached.
      .use('*', async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        await next();
      })
      .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
      .get(`/${RETURN_POSITION_SEGMENT}`, requirePermission('orders.read'), async (c) => {
        // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
        const orderId = c.req.param('orderId');
        if (!UUID_PATTERN.test(orderId)) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.NOT_FOUND,
            RETURN_POSITION_MESSAGES.ORDER_NOT_FOUND
          );
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        return c.json(
          await readReturnPosition({
            // The session account, not a body or path value, is the actor the member must belong to.
            userId: c.get('user').id,
            workspaceId,
            memberId,
            permissions,
            orderId: orderId.toLowerCase(),
          })
        );
      })
  );
}
