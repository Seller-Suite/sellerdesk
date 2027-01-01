import { zValidator } from '@hono/zod-validator';
import {
  AI_COPILOT_PROPOSALS_SEGMENT,
  AI_COPILOT_REQUIRED_PERMISSIONS,
  AI_COPILOT_ROUTE_SEGMENT,
  API_ERROR_CODES,
  aiCopilotProposalResponseSchema,
  aiCopilotActorRequestSchema,
  aiCopilotActorResponseSchema,
  permissionsForRole,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { bodyLimit } from 'hono/body-limit';

import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requireAuth } from '../../middleware/requireAuth';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { AI_COPILOT_MESSAGES } from './constants';
import { AgentAccessLostError, AgentContextError, type AgentAccessLostKind } from './errors';
import { proposeAgentAction } from './proposeAction';
import type { AgentConversationAccess, AgentProposalDependencies } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  conversationAccess: AgentConversationAccess;
  /** `null` until an approved provider is configured: the route then answers 503 and reads nothing. */
  agent: AgentProposalDependencies | null;
  /** The clock used to stamp a response; injectable so tests are deterministic. */
  now?: () => Date;
};

const conversationIdSchema = z.uuid();

/** Orders a permission list so two lists with the same members compare equal. */
function permissionKey(permissions: readonly string[]): string {
  return [...permissions].sort().join(',');
}

/** Answers the refusal for the check that failed; none of them says anything about the conversation's content. */
function respondAccessLost(c: Context, kind: AgentAccessLostKind) {
  switch (kind) {
    case 'unauthorized':
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AI_COPILOT_MESSAGES.UNAUTHORIZED);
    case 'workspace':
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AI_COPILOT_MESSAGES.WORKSPACE_NOT_FOUND
      );
    case 'forbidden':
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AI_COPILOT_MESSAGES.FORBIDDEN);
    case 'conversation':
      return jsonError(
        c,
        404,
        API_ERROR_CODES.CONVERSATION_NOT_FOUND,
        AI_COPILOT_MESSAGES.CONVERSATION_NOT_FOUND
      );
  }
}

/**
 * Mounts the draft-only proposal endpoint under a conversation. The workspace, member and permissions come
 * from the validated session, never from the request; the endpoint sends nothing and writes nothing.
 * The caller is authorized again, from a fresh session read, before the provider, after it and at the end.
 */
export function createAiAgentRoutes({
  getSessionUser,
  findMembership,
  conversationAccess,
  agent,
  now = () => new Date(),
}: Dependencies) {
  async function generate(
    c: Context<WorkspaceContext>,
    expectedMemberId?: string,
    expectedUserId?: string
  ) {
    c.header('Cache-Control', 'private, no-store');
    const parsedConversationId = conversationIdSchema.safeParse(c.req.param('conversationId'));
    const { workspaceId } = c.get('workspace');
    if (!parsedConversationId.success) {
      return respondAccessLost(c, 'conversation');
    }
    if (
      expectedMemberId !== undefined &&
      c.get('workspace').memberId.toLowerCase() !== expectedMemberId.toLowerCase()
    ) {
      return respondAccessLost(c, 'workspace');
    }
    if (
      expectedUserId !== undefined &&
      c.get('user').id.toLowerCase() !== expectedUserId.toLowerCase()
    ) {
      return respondAccessLost(c, 'workspace');
    }
    if (!agent) {
      return jsonError(
        c,
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE,
        AI_COPILOT_MESSAGES.NOT_CONFIGURED
      );
    }
    const scope = { workspaceId, conversationId: parsedConversationId.data.toLowerCase() };
    // The actor and grants the request started with; every later check must still match them exactly.
    const original = {
      userId: c.get('user').id,
      memberId: c.get('workspace').memberId,
      permissions: permissionKey(c.get('workspace').permissions),
    };
    if (!(await conversationAccess(scope))) {
      return respondAccessLost(c, 'conversation');
    }

    // Reads the live session and membership on every call, never the identity captured at the start.
    const revalidate = async () => {
      const user = await getSessionUser(c.req.raw.headers);
      if (!user || user.id !== original.userId) {
        throw new AgentAccessLostError('unauthorized');
      }
      const membership = await findMembership(workspaceId, user.id);
      if (!membership || membership.memberId !== original.memberId) {
        throw new AgentAccessLostError('workspace');
      }
      const current = permissionsForRole(membership.role);
      if (
        permissionKey(current) !== original.permissions ||
        !AI_COPILOT_REQUIRED_PERMISSIONS.every((permission) => current.includes(permission))
      ) {
        throw new AgentAccessLostError('forbidden');
      }
      if (!(await conversationAccess(scope))) {
        throw new AgentAccessLostError('conversation');
      }
    };

    let result;
    try {
      // Recheck before any history read, including the bound request's exact member.
      if (expectedMemberId !== undefined) await revalidate();
      result = await proposeAgentAction({ ...agent, revalidate }, scope);
      // Authorize once more after the whole call, so nothing is returned to a caller who lost access.
      await revalidate();
    } catch (error) {
      if (error instanceof AgentAccessLostError) {
        return respondAccessLost(c, error.kind);
      }
      if (error instanceof AgentContextError) {
        return jsonError(
          c,
          422,
          API_ERROR_CODES.VALIDATION_FAILED,
          AI_COPILOT_MESSAGES.NO_READABLE_MESSAGES
        );
      }
      throw error;
    }
    if (
      result.scope.workspaceId !== scope.workspaceId ||
      result.scope.conversationId !== scope.conversationId
    ) {
      throw new Error('Agent result scope mismatch');
    }
    const response = aiCopilotProposalResponseSchema.parse({
      proposal: result,
      draftOnly: true,
      generatedAt: now().toISOString(),
    });
    if (expectedMemberId !== undefined) {
      return c.json(
        aiCopilotActorResponseSchema.parse({
          ...response,
          memberId: original.memberId,
          ...(expectedUserId !== undefined ? { userId: original.userId } : {}),
        }),
        200
      );
    }
    return c.json(response, 200);
  }

  return new Hono<WorkspaceContext>()
    .basePath(
      `${WORKSPACES_BASE_PATH}/:workspaceId/${AI_COPILOT_ROUTE_SEGMENT}/conversations/:conversationId`
    )
    .use(`/${AI_COPILOT_PROPOSALS_SEGMENT}/actor-bound`, async (c, next) => {
      c.header('Cache-Control', 'private, no-store');
      await next();
    })
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .post(
      `/${AI_COPILOT_PROPOSALS_SEGMENT}`,
      requirePermission('inbox.read'),
      requirePermission('inbox.reply'),
      requirePermission('products.read'),
      (c) => generate(c)
    )
    .post(
      `/${AI_COPILOT_PROPOSALS_SEGMENT}/actor-bound`,
      requirePermission('inbox.read'),
      requirePermission('inbox.reply'),
      requirePermission('products.read'),
      bodyLimit({ maxSize: 1024 }),
      requireJsonBody,
      zValidator('json', aiCopilotActorRequestSchema, (result, c) => {
        if (!result.success) {
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Invalid assistant request.');
        }
        return undefined;
      }),
      (c) => {
        const body = c.req.valid('json');
        return generate(c, body.expectedMemberId, body.expectedUserId);
      }
    );
}
