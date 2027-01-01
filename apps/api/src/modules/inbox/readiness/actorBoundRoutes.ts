import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  actorBoundReceiptHealthRequestSchema,
  actorBoundReceiptHealthResponseSchema,
  permissionsForRole,
} from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../../middleware/constants';
import { requireAuth } from '../../../middleware/requireAuth';
import { requireJsonBody } from '../../../middleware/requireJsonBody';
import { requirePermission } from '../../../middleware/requirePermission';
import { requireWorkspace } from '../../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../../middleware/types';
import { jsonError } from '../../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../../workspaces/constants';
import { READINESS_PERMISSION } from './constants';
import { ReceiptHealthRequestError } from './errors';
import type { ReceiptHealthReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readReceiptHealth: ReceiptHealthReader;
};

/** Private read-only route: actor-bound aggregate snapshot, separately mounted from the existing GET. */
export function createActorBoundReceiptHealthRoutes({
  getSessionUser,
  findMembership,
  readReceiptHealth,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      if (!(error instanceof ReceiptHealthRequestError)) throw error;
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    })
    .post(
      '/setup/actor-bound',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission(READINESS_PERMISSION),
      async (c, next) => {
        if (
          c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        ) {
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        }
        return next();
      },
      bodyLimit({
        maxSize: 512,
        onError: (c) =>
          jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
      }),
      requireJsonBody,
      zValidator('json', actorBoundReceiptHealthRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(c, 400, API_ERROR_CODES.VALIDATION_FAILED, 'Invalid request.');
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const userId = c.get('user').id;
        if (c.req.valid('json').expectedMemberId !== memberId) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        }
        // The real existing reader checks this exact actor in its repeatable-read transaction,
        // then projects only the workspace health counts/codes. No client actor value authorizes it.
        const snapshot = await readReceiptHealth({ userId, memberId, workspaceId });
        if (snapshot.workspaceId !== workspaceId) throw new ReceiptHealthRequestError();
        const response = actorBoundReceiptHealthResponseSchema.parse({
          memberId,
          health: snapshot,
        });
        const freshMember = await findMembership(workspaceId, userId);
        if (freshMember?.memberId !== memberId) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        }
        if (!permissionsForRole(freshMember.role).includes(READINESS_PERMISSION)) {
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        }
        // Final original-request session resolution follows the last awaited membership lookup.
        // SessionUser supplies only an account ID, not a server-issued session identifier.
        const freshUser = await getSessionUser(c.req.raw.headers);
        if (freshUser?.id !== userId) {
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        }
        return c.json(response);
      }
    );
}

export type ActorBoundReceiptHealthAppType = ReturnType<typeof createActorBoundReceiptHealthRoutes>;
