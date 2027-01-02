import {
  API_ERROR_CODES,
  actorBoundReturnPositionRequestSchema,
  actorBoundReturnPositionResponseSchema,
  permissionsForRole,
} from '@repo/contracts';
import { zValidator } from '@hono/zod-validator';
import { bodyLimit } from 'hono/body-limit';
import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireJsonBody } from '../../middleware/requireJsonBody';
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
      .post(
        `/${RETURN_POSITION_SEGMENT}/actor-bound`,
        requirePermission('orders.read'),
        async (c, next) => {
          if (
            c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
          )
            return jsonError(
              c,
              400,
              API_ERROR_CODES.MALFORMED_REQUEST,
              AUTH_MESSAGES.MALFORMED_REQUEST
            );
          return next();
        },
        bodyLimit({
          maxSize: 512,
          onError: (c) =>
            jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
        }),
        requireJsonBody,
        zValidator('json', actorBoundReturnPositionRequestSchema, (result, c) => {
          if (!result.success)
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              'Invalid return position request.'
            );
          return undefined;
        }),
        async (c) => {
          if ([...new URL(c.req.url).searchParams].length)
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              'Invalid return position request.'
            );
          const orderId = c.req.param('orderId');
          const { workspaceId, memberId, role, permissions } = c.get('workspace');
          const userId = c.get('user').id;
          const body = c.req.valid('json');
          if (!UUID_PATTERN.test(orderId) || orderId !== orderId.toLowerCase())
            return jsonError(
              c,
              404,
              API_ERROR_CODES.NOT_FOUND,
              RETURN_POSITION_MESSAGES.ORDER_NOT_FOUND
            );
          if (
            workspaceId !== workspaceId.toLowerCase() ||
            body.expectedUserId !== userId ||
            body.expectedMemberId !== memberId
          )
            return jsonError(
              c,
              404,
              API_ERROR_CODES.WORKSPACE_NOT_FOUND,
              AUTH_MESSAGES.WORKSPACE_NOT_FOUND
            );
          // Trusted route identity; expected body values only ever narrow it.
          const position = await readReturnPosition({
            workspaceId,
            memberId,
            userId,
            permissions,
            role,
            orderId,
          });
          if (position.orderId !== orderId) throw new Error('return_position_order_mismatch');
          const result = actorBoundReturnPositionResponseSchema.parse({
            workspaceId,
            memberId,
            userId,
            position,
          });
          const member = await findMembership(workspaceId, userId);
          if (member?.memberId !== memberId)
            return jsonError(
              c,
              404,
              API_ERROR_CODES.WORKSPACE_NOT_FOUND,
              AUTH_MESSAGES.WORKSPACE_NOT_FOUND
            );
          if (member.role !== role || !permissionsForRole(member.role).includes('orders.read'))
            return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, RETURN_POSITION_MESSAGES.FORBIDDEN);
          const user = await getSessionUser(c.req.raw.headers);
          if (user?.id !== userId)
            return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
          return c.json(result, 200);
        }
      )
  );
}
