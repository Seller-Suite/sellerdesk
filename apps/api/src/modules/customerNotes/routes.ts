import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CUSTOMER_NOTES_ROUTE,
  CUSTOMER_NOTES_SEGMENT,
  customerNotesPageSchema,
  customerNotesPathSchema,
  customerNotesRequestSchema,
  roleHasPermission,
} from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requirePermission } from '../../middleware/requirePermission';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { MAX_READ_BODY_BYTES, MESSAGES, READ_PERMISSION } from './constants';
import { CustomerNotesError } from './errors';
import type { CustomerNotesReader, CustomerNotesScopeVerifier } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readNotes: CustomerNotesReader;
  verifyScope: CustomerNotesScopeVerifier;
};

/** Staged only: POST is a private read, not a create endpoint. No unbound GET or mutation routes. */
export function createCustomerNotesRoutes({
  getSessionUser,
  findMembership,
  readNotes,
  verifyScope,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${CUSTOMER_NOTES_ROUTE}/:customerId`)
    .onError((error, c) => {
      if (!(error instanceof CustomerNotesError)) throw error;
      if (error.kind === 'workspace')
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      if (error.kind === 'forbidden')
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, MESSAGES.forbidden);
      if (error.kind === 'invalid')
        return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, MESSAGES.invalid);
      return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, MESSAGES.notFound);
    })
    .use(
      `/${CUSTOMER_NOTES_SEGMENT}`,
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        await next();
      },
      requireAuth(getSessionUser),
      requireWorkspace(findMembership)
    )
    .post(
      `/${CUSTOMER_NOTES_SEGMENT}`,
      requirePermission(READ_PERMISSION),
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
        maxSize: MAX_READ_BODY_BYTES,
        onError: (c) =>
          jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
      }),
      requireJsonBody,
      zValidator('json', customerNotesRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, MESSAGES.invalid);
        return undefined;
      }),
      async (c) => {
        if ([...new URL(c.req.url).searchParams].length)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, MESSAGES.invalid);
        const { workspaceId, memberId, role, permissions } = c.get('workspace');
        const userId = c.get('user').id;
        const path = customerNotesPathSchema.safeParse({
          workspaceId,
          customerId: c.req.param('customerId'),
        });
        if (!path.success) return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, MESSAGES.notFound);
        const body = c.req.valid('json');
        if (
          body.expectedMemberId.toLowerCase() !== memberId.toLowerCase() ||
          body.expectedUserId.toLowerCase() !== userId.toLowerCase()
        )
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        const scope = {
          workspaceId,
          customerId: path.data.customerId.toLowerCase(),
          memberId,
          userId,
          role,
          permissions,
        };
        const page = customerNotesPageSchema.parse(await readNotes({ ...scope, body }));
        if (
          page.workspaceId !== workspaceId.toLowerCase() ||
          page.customerId !== scope.customerId ||
          page.memberId !== memberId.toLowerCase()
        )
          throw new Error('Customer notes response scope mismatch');
        await verifyScope(scope);
        const member = await findMembership(workspaceId, userId);
        if (member?.memberId !== memberId)
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        if (member.role !== role || !roleHasPermission(member.role, READ_PERMISSION))
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, MESSAGES.forbidden);
        // The last awaited check is a fresh session read from the original request.
        if ((await getSessionUser(c.req.raw.headers))?.id !== userId)
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        return c.json(page, 200);
      }
    );
}
