import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  TEMPLATE_CHOOSER_DEFAULT_LIMIT,
  templateChooserQuerySchema,
  templateChooserResponseSchema,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';
import { z } from 'zod';

import { requireAuth } from '../../../middleware/requireAuth';
import { requirePermission } from '../../../middleware/requirePermission';
import { requireWorkspace } from '../../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../../middleware/types';
import { AUTH_MESSAGES } from '../../../middleware/constants';
import { jsonError } from '../../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../../workspaces/constants';
import { listApprovedTemplates } from './queries';
import { decodeTemplateCursor, markReplyPrivateNoStore } from './utils';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
};

// Turn a failed query check into the shared validation error.
function validate(result: { success: boolean }) {
  if (!result.success) throw new Error('validation_failed');
}

// Mount at / with the other inbox routers; the guards sit on the route so no other inbox path is affected.
export function createTemplateChooserRoutes({ db, getSessionUser, findMembership }: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      switch (error.message) {
        case 'channel_not_found':
          return jsonError(c, 404, API_ERROR_CODES.CHANNEL_NOT_FOUND, 'Channel not found.');
        case 'workspace_not_found':
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        case 'forbidden':
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        case 'validation_failed':
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Check the request.');
        default:
          throw error;
      }
    })
    .use('/channels/:channelId/templates', markReplyPrivateNoStore)
    .get(
      '/channels/:channelId/templates',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      zValidator('query', templateChooserQuerySchema, validate),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const channelId = c.req.param('channelId');
        if (!z.uuid().safeParse(channelId).success) throw new Error('channel_not_found');
        const { name, language, q, limit, cursor } = c.req.valid('query');
        const after = cursor === undefined ? undefined : decodeTemplateCursor(cursor);
        if (after === null) throw new Error('validation_failed');
        const result = await listApprovedTemplates(
          db,
          { workspaceId, memberId, userId: c.get('user').id },
          channelId,
          {
            name,
            language,
            q,
            after,
            limit: limit ?? TEMPLATE_CHOOSER_DEFAULT_LIMIT,
          }
        );
        return c.json(templateChooserResponseSchema.parse(result));
      }
    );
}
