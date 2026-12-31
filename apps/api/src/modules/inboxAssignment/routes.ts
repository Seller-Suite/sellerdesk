import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  assignConversationInputSchema,
  assignConversationResultSchema,
  conversationAssignmentSchema,
} from '@repo/contracts';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';

import { PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { assignConversation, readAssignment } from './assignment';
import { ASSIGNMENT_MESSAGES } from './constants';
import { AssignmentError } from './errors';
import type { AssignmentDependencies } from './types';

// Marks every response, including auth, membership, validation and error refusals, as private and uncacheable before anything else runs.
const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
  await next();
  c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
});

// Builds the assignment routes under the inbox base path; mount them beside the inbox router in the application.
export function createInboxAssignmentRoutes({
  db,
  getSessionUser,
  findMembership,
  onChange = () => undefined,
}: AssignmentDependencies) {
  const read = requirePermission('inbox.read');
  const change = requirePermission('inbox.reply');
  const thread = '/conversations/:conversationId';
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      if (!(error instanceof AssignmentError)) throw error;
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      switch (error.code) {
        case 'not_found':
          return jsonError(
            c,
            404,
            API_ERROR_CODES.CONVERSATION_NOT_FOUND,
            ASSIGNMENT_MESSAGES.CONVERSATION_NOT_FOUND
          );
        case 'actor_unavailable':
          return jsonError(
            c,
            403,
            API_ERROR_CODES.FORBIDDEN,
            ASSIGNMENT_MESSAGES.ACTOR_UNAVAILABLE
          );
        case 'assignee_unavailable':
          return jsonError(
            c,
            422,
            API_ERROR_CODES.ASSIGNEE_UNAVAILABLE,
            ASSIGNMENT_MESSAGES.ASSIGNEE_UNAVAILABLE
          );
        case 'conflict':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.ASSIGNMENT_CONFLICT,
            ASSIGNMENT_MESSAGES.CONFLICT,
            undefined,
            error.currentRevision === undefined
              ? undefined
              : { currentRevision: error.currentRevision }
          );
      }
    })
    .use('*', noStore, requireAuth(getSessionUser), requireWorkspace(findMembership))
    .use(`${thread}/*`, async (c, next) => {
      if (!z.uuid().safeParse(c.req.param('conversationId')).success) {
        throw new AssignmentError('not_found');
      }
      return next();
    })
    .get(`${thread}/assignment`, read, async (c) => {
      const { workspaceId, memberId, permissions } = c.get('workspace');
      const assignment = await readAssignment(workspaceId, db, {
        userId: c.get('user').id,
        memberId,
        claimedPermissions: permissions,
        conversationId: c.req.param('conversationId'),
      });
      return c.json(conversationAssignmentSchema.parse(assignment));
    })
    .put(
      `${thread}/assignee`,
      change,
      requireJsonBody,
      zValidator('json', assignConversationInputSchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ASSIGNMENT_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const conversationId = c.req.param('conversationId');
        const { result, previousAssigneeMemberId } = await assignConversation(workspaceId, db, {
          ...c.req.valid('json'),
          userId: c.get('user').id,
          memberId,
          claimedPermissions: permissions,
          conversationId,
        });
        if (result.changed) {
          // A failed realtime hint cannot undo a committed assignment.
          try {
            await onChange({
              workspaceId,
              conversationId,
              actorMemberId: memberId,
              assigneeMemberId: result.assigneeMemberId,
              previousAssigneeMemberId,
            });
          } catch {
            console.warn('Inbox assignment notification failed');
          }
        }
        return c.json(assignConversationResultSchema.parse(result));
      }
    );
}

/** The route type the typed client imports; it never loads server startup code at runtime. */
export type InboxAssignmentAppType = ReturnType<typeof createInboxAssignmentRoutes>;
