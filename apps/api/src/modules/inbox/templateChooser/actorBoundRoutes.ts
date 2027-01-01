import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  TEMPLATE_CHOOSER_DEFAULT_LIMIT,
  templatePreviewRequestSchema,
  templatePreviewResponseSchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { AUTH_MESSAGES } from '../../../middleware/constants';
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
import type { AuthSessionReader } from '../../auth/types';
import { WORKSPACES_BASE_PATH } from '../../workspaces/constants';
import { readActorBoundTemplatePreview, TemplatePreviewRefused } from './actorBoundPreview';
import { decodeTemplateCursor, markReplyPrivateNoStore } from './utils';

/** Staged preview-only route. Never mounted by the legacy GET factory or production app. */
export function createActorBoundTemplatePreviewRoutes({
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
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox/channels/:channelId/templates`)
    .onError((error, c) => {
      if (error instanceof TemplatePreviewRefused) {
        if (error.status === 401)
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        if (error.status === 403)
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      }
      if (error.message === 'channel_not_found')
        return jsonError(c, 404, API_ERROR_CODES.CHANNEL_NOT_FOUND, 'Channel not found.');
      throw error;
    })
    .use('/preview', markReplyPrivateNoStore)
    .post(
      '/preview',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      async (c, next) => {
        if ([...new URL(c.req.url).searchParams].length)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Search must be in the body.'
          );
        if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json'))
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        return next();
      },
      bodyLimit({ maxSize: 8192 }),
      requireJsonBody,
      zValidator('json', templatePreviewRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Check the template preview request.'
          );
        return undefined;
      }),
      async (c) => {
        const userId = c.get('user').id;
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const channelId = c.req.param('channelId');
        if (!z.uuid().safeParse(channelId).success) throw new TemplatePreviewRefused(404);
        const {
          expectedUserId,
          expectedSessionId,
          expectedMemberId,
          expectedConversationId,
          expectedPermissions,
          cursor,
          ...filters
        } = c.req.valid('json');
        if (userId !== expectedUserId) throw new TemplatePreviewRefused(401);
        if (memberId !== expectedMemberId) throw new TemplatePreviewRefused(404);
        if ([...permissions].sort().join(',') !== [...expectedPermissions].sort().join(','))
          throw new TemplatePreviewRefused(403);
        const after = cursor === undefined ? undefined : decodeTemplateCursor(cursor);
        if (after === null)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Check the template preview request.'
          );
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
          throw new TemplatePreviewRefused(401);
        const page = await readActorBoundTemplatePreview(
          db,
          {
            workspaceId,
            userId,
            memberId,
            sessionId: expectedSessionId,
            sessionToken: verified.data.session.token,
            permissions,
          },
          channelId,
          expectedConversationId,
          { ...filters, after, limit: filters.limit ?? TEMPLATE_CHOOSER_DEFAULT_LIMIT }
        );
        return c.json(templatePreviewResponseSchema.parse(page));
      }
    );
}
export type ActorBoundTemplatePreviewAppType = ReturnType<
  typeof createActorBoundTemplatePreviewRoutes
>;
