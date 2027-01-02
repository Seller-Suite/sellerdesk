import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  inboxLinkedCustomerRequestSchema,
  inboxLinkedCustomerResponseSchema,
  permissionsForRole,
  type InboxLinkedCustomerResponse,
} from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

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
import type { AuthSessionReader } from '../../auth/types';
import type { LinkedCustomerRead } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  getSession: AuthSessionReader;
  readSummary: (request: LinkedCustomerRead) => Promise<InboxLinkedCustomerResponse>;
};

export function createInboxLinkedCustomerRoutes({
  getSessionUser,
  findMembership,
  getSession,
  readSummary,
}: Dependencies) {
  const sessionSchema = z.object({
    user: z.object({ id: z.uuid() }),
    session: z.object({ id: z.uuid(), userId: z.uuid(), token: z.string().min(1) }),
  });
  const sessionOf = async (headers: Headers) =>
    sessionSchema.safeParse(
      await getSession({ headers, query: { disableCookieCache: true, disableRefresh: true } })
    );
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error.message === 'unauthorized')
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
      if (error.message === 'workspace_not_found')
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      if (error.message === 'forbidden')
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
      if (error.message === 'not_found')
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Linked customer not found.');
      throw error;
    })
    .post(
      '/conversations/:conversationId/linked-customer',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('inbox.read'),
      async (c, next) => {
        c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
        if (
          new URL(c.req.url).search ||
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
      zValidator('json', inboxLinkedCustomerRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            'Invalid linked customer request.'
          );
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const userId = c.get('user').id;
        const conversationId = z.uuid().safeParse(c.req.param('conversationId'));
        const input = c.req.valid('json');
        if (
          !conversationId.success ||
          input.expectedUserId !== userId ||
          input.expectedMemberId !== memberId
        )
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Linked customer not found.');
        const verified = await sessionOf(c.req.raw.headers);
        if (
          !verified.success ||
          verified.data.user.id !== userId ||
          verified.data.session.userId !== userId ||
          verified.data.session.id !== input.expectedSessionId
        )
          throw new Error('unauthorized');
        const response = inboxLinkedCustomerResponseSchema.parse(
          await readSummary({
            workspaceId,
            userId,
            memberId,
            permissions,
            conversationId: conversationId.data,
            customerId: input.expectedCustomerId,
            sessionId: input.expectedSessionId,
            sessionToken: verified.data.session.token,
          })
        );
        if (
          response.workspaceId !== workspaceId ||
          response.userId !== userId ||
          response.memberId !== memberId ||
          response.sessionId !== input.expectedSessionId ||
          response.conversationId !== conversationId.data ||
          response.customer.customerId !== input.expectedCustomerId
        )
          throw new Error('not_found');
        if (response.customer.orders !== null && !permissions.includes('orders.read'))
          throw new Error('forbidden');
        const freshMember = await findMembership(workspaceId, userId);
        if (freshMember?.memberId !== memberId)
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        const grants = permissionsForRole(freshMember.role);
        if (
          [...grants].sort().join(',') !== [...permissions].sort().join(',') ||
          !grants.includes('inbox.read') ||
          (response.customer.orders !== null && !grants.includes('orders.read'))
        )
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        const freshUser = await sessionOf(c.req.raw.headers);
        if (
          !freshUser.success ||
          freshUser.data.user.id !== userId ||
          freshUser.data.session.userId !== userId ||
          freshUser.data.session.id !== input.expectedSessionId ||
          freshUser.data.session.token !== verified.data.session.token
        )
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        return c.json(response);
      }
    );
}

export type InboxLinkedCustomerAppType = ReturnType<typeof createInboxLinkedCustomerRoutes>;
