import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  quickReplyReadRequestSchema,
  quickReplyReadResponseSchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AuthSessionReader } from '../auth/types';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { QuickReplyReadRefused, readQuickReplies } from './readQuickReplies';

/** Read-only route factory; kept separate until the shared app owner serializes its mount. */
export function createQuickReplyReadRoutes({
  db,
  getSessionUser,
  findMembership,
  getSession,
}: {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  getSession: AuthSessionReader;
}) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/quick-replies`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (!(error instanceof QuickReplyReadRefused)) throw error;
      if (error.status === 401)
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
      if (error.status === 404)
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    })
    .post(
      '/search',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      async (c, next) => {
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'The search must be in the request body.'
          );
        }
        if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        }
        return next();
      },
      bodyLimit({ maxSize: 2048 }),
      requireJsonBody,
      zValidator('json', quickReplyReadRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Check the quick reply search.'
          );
        return undefined;
      }),
      async (c) => {
        const userId = c.get('user').id;
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const { expectedUserId, expectedMemberId, expectedSessionId, ...query } =
          c.req.valid('json');
        if (expectedUserId !== userId) throw new QuickReplyReadRefused(401);
        if (expectedMemberId !== memberId) throw new QuickReplyReadRefused(404);
        // Better Auth validates the real header-bound credential outside the DB transaction.
        // Fail closed if its server result lacks the exact session token/id; never return either token or internals.
        const verified = z
          .object({
            user: z.object({ id: z.uuid() }),
            session: z.object({ id: z.uuid(), userId: z.uuid(), token: z.string().min(1) }),
          })
          .safeParse(
            await getSession({
              headers: c.req.raw.headers,
              query: { disableCookieCache: true, disableRefresh: true },
            })
          );
        if (
          !verified.success ||
          verified.data.user.id !== userId ||
          verified.data.session.userId !== userId ||
          verified.data.session.id !== expectedSessionId
        )
          throw new QuickReplyReadRefused(401);
        const result = await readQuickReplies(
          db,
          {
            workspaceId,
            memberId,
            userId,
            permissions,
            sessionId: expectedSessionId,
            sessionToken: verified.data.session.token,
          },
          query
        );
        return c.json(quickReplyReadResponseSchema.parse(result));
      }
    );
}
export type QuickReplyReadAppType = ReturnType<typeof createQuickReplyReadRoutes>;
