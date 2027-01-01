import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  actorBoundAssignmentChangeRequestSchema,
  actorBoundAssignmentChangeResponseSchema,
  actorBoundAssignmentRequestSchema,
  actorBoundAssignmentResponseSchema,
  actorBoundAssignmentRosterResponseSchema,
  permissionsForRole,
  type Permission,
  assignConversationInputSchema,
  assignConversationResultSchema,
  conversationAssignmentSchema,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';

import { AUTH_MESSAGES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { assignConversation, readAssignment, readAssignmentRoster } from './assignment';
import { ASSIGNMENT_MESSAGES } from './constants';
import { AssignmentError } from './errors';
import type { AssignmentChangeOutcome, AssignmentDependencies } from './types';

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
  const maxBoundBody = bodyLimit({
    maxSize: 512,
    onError: (c) =>
      jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
  });

  // Re-read the original request's session and active membership. The expected member is
  // a precondition, never an identity supplied by the caller. SessionUser does not carry a
  // server-issued session ID; the host binds that separately to its actual root opening.
  async function checkActor(
    c: Context<WorkspaceContext>,
    expectedMemberId: string,
    required: readonly Permission[]
  ) {
    const { workspaceId, memberId, permissions } = c.get('workspace');
    const userId = c.get('user').id;
    if (expectedMemberId !== memberId) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }
    const session = await getSessionUser(c.req.raw.headers);
    if (session?.id !== userId) {
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    }
    const member = await findMembership(workspaceId, userId);
    if (member?.memberId !== memberId) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }
    const current = permissionsForRole(member.role);
    if (
      !required.every((permission) => current.includes(permission)) ||
      [...current].sort().join(',') !== [...permissions].sort().join(',')
    ) {
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    }
    // A session can retire while the membership lookup waits.
    if ((await getSessionUser(c.req.raw.headers))?.id !== userId) {
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    }
    return null;
  }

  function actor(c: Context<WorkspaceContext>, conversationId: string) {
    const { memberId, permissions } = c.get('workspace');
    return { userId: c.get('user').id, memberId, claimedPermissions: permissions, conversationId };
  }

  async function notifyChanged(
    c: Context<WorkspaceContext>,
    conversationId: string,
    { result, previousAssigneeMemberId }: AssignmentChangeOutcome
  ) {
    if (!result.changed) return;
    const { workspaceId, memberId } = c.get('workspace');
    try {
      await onChange({
        workspaceId,
        conversationId,
        actorMemberId: memberId,
        assigneeMemberId: result.assigneeMemberId,
        previousAssigneeMemberId,
      });
    } catch {
      // A failed best-effort realtime hint cannot undo a committed assignment.
      console.warn('Inbox assignment notification failed');
    }
  }

  return (
    new Hono<WorkspaceContext>()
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
          await notifyChanged(c, conversationId, { result, previousAssigneeMemberId });
          return c.json(assignConversationResultSchema.parse(result));
        }
      )
      // These actor-bound variants are staged with the assignment router, which is not mounted by
      // createApp. No production gate or existing assignment permission/CAS semantics change.
      .post(
        `${thread}/assignment/actor-bound`,
        read,
        maxBoundBody,
        requireJsonBody,
        zValidator('json', actorBoundAssignmentRequestSchema, (result, c) => {
          if (!result.success)
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              ASSIGNMENT_MESSAGES.VALIDATION_FAILED
            );
          return undefined;
        }),
        async (c) => {
          const { expectedMemberId } = c.req.valid('json');
          const required = ['inbox.read'] as const;
          const pre = await checkActor(c, expectedMemberId, required);
          if (pre) return pre;
          const { workspaceId, memberId } = c.get('workspace');
          let assignment;
          try {
            assignment = await readAssignment(
              workspaceId,
              db,
              actor(c, c.req.param('conversationId'))
            );
          } catch (error) {
            const refusal = await checkActor(c, expectedMemberId, required);
            if (refusal) return refusal;
            throw error;
          }
          const response = actorBoundAssignmentResponseSchema.parse({
            workspaceId,
            memberId,
            assignment,
          });
          const refusal = await checkActor(c, expectedMemberId, required);
          return refusal ?? c.json(response);
        }
      )
      .post(
        `${thread}/assignment/actor-bound-members`,
        read,
        requirePermission('members.view'),
        maxBoundBody,
        requireJsonBody,
        zValidator('json', actorBoundAssignmentRequestSchema, (result, c) => {
          if (!result.success)
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              ASSIGNMENT_MESSAGES.VALIDATION_FAILED
            );
          return undefined;
        }),
        async (c) => {
          const { expectedMemberId } = c.req.valid('json');
          const required = ['inbox.read', 'members.view'] as const;
          const pre = await checkActor(c, expectedMemberId, required);
          if (pre) return pre;
          const { workspaceId, memberId } = c.get('workspace');
          const conversationId = c.req.param('conversationId');
          let roster;
          try {
            roster = await readAssignmentRoster(workspaceId, db, actor(c, conversationId));
          } catch (error) {
            const refusal = await checkActor(c, expectedMemberId, required);
            if (refusal) return refusal;
            throw error;
          }
          // Deliberately project only the existing assignment roster fields. Do not expose
          // team-management versions, actions, identity fields or entitlement information.
          const response = actorBoundAssignmentRosterResponseSchema.parse({
            workspaceId,
            memberId,
            conversationId,
            members: roster,
          });
          const refusal = await checkActor(c, expectedMemberId, required);
          return refusal ?? c.json(response);
        }
      )
      .put(
        `${thread}/assignee/actor-bound`,
        read,
        change,
        maxBoundBody,
        requireJsonBody,
        zValidator('json', actorBoundAssignmentChangeRequestSchema, (result, c) => {
          if (!result.success)
            return jsonError(
              c,
              422,
              API_ERROR_CODES.VALIDATION_FAILED,
              ASSIGNMENT_MESSAGES.VALIDATION_FAILED
            );
          return undefined;
        }),
        async (c) => {
          const { expectedMemberId, ...input } = c.req.valid('json');
          const required = ['inbox.read', 'inbox.reply'] as const;
          const pre = await checkActor(c, expectedMemberId, required);
          if (pre) return pre;
          const { workspaceId, memberId } = c.get('workspace');
          const conversationId = c.req.param('conversationId');
          let outcome;
          try {
            // Reuse the exact existing transaction: same actor lock, CAS, assignee eligibility and
            // idempotent no-op. No new transition or assignment policy is introduced.
            outcome = await assignConversation(workspaceId, db, {
              ...input,
              ...actor(c, conversationId),
            });
          } catch (error) {
            const refusal = await checkActor(c, expectedMemberId, required);
            if (refusal) return refusal;
            throw error;
          }
          await notifyChanged(c, conversationId, outcome);
          const response = actorBoundAssignmentChangeResponseSchema.parse({
            workspaceId,
            memberId,
            result: outcome.result,
          });
          // A revocation just after commit cannot roll back a completed change; withhold the reply
          // and let the original opening reconcile by a fresh read, never automatic mutation replay.
          const refusal = await checkActor(c, expectedMemberId, required);
          return refusal ?? c.json(response);
        }
      )
  );
}

/** The route type the typed client imports; it never loads server startup code at runtime. */
export type InboxAssignmentAppType = ReturnType<typeof createInboxAssignmentRoutes>;
