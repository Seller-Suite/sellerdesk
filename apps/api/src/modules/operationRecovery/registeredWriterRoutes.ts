import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  isWorkspaceRole,
  registeredWriterRequestSchema,
  roleHasPermission,
  type OperationRecoveryKind,
  type RegisteredWriterAck,
  type RegisteredWriterParsedRequest,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

import {
  AUTH_MESSAGES,
  ERROR_CODES,
  PRIVATE_CACHE_CONTROL,
  WORKSPACE_ID_PARAM,
} from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';

import { OperationRecoveryError, requiredRecoveryPermission, type RecoveryActor } from './boundary';

export type RegisteredWriterService = (
  db: Database,
  actor: RecoveryActor,
  command: RegisteredWriterParsedRequest
) => Promise<void>;

type Dependencies = {
  dispatch: RegisteredWriterService;
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** Separate staged test switch. Never mount this router in ordinary startup. */
  enabled?: boolean;
  /** Independent trusted business-feature gate; registry admission cannot enable a writer. */
  isKindEnabled?: (kind: OperationRecoveryKind) => boolean;
};

const invalid = (c: Context) =>
  jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Invalid registered writer request.');
const notFound = (c: Context) =>
  jsonError(c, 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND, AUTH_MESSAGES.WORKSPACE_NOT_FOUND);
const unauthorized = (c: Context) =>
  jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
const forbidden = (c: Context) =>
  jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
const unavailable = (c: Context) =>
  jsonError(c, 409, API_ERROR_CODES.IDEMPOTENCY_CONFLICT, 'Registered writer is unavailable.');

export function createRegisteredWriterRoutes({
  db,
  getSessionUser,
  findMembership,
  enabled = false,
  isKindEnabled = () => false,
  dispatch,
}: Dependencies) {
  const privateResponse = createMiddleware<WorkspaceContext>(async (c, next) => {
    c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    await next();
  });
  const noQuery = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (new URL(c.req.url).search !== '') return invalid(c);
    await next();
    return undefined;
  });
  // The wire acknowledgement and guarded SDK require canonical lowercase workspace UUIDs.
  // Reject aliases before membership lookup or any writer can commit against an invalid ACK scope.
  const canonicalWorkspace = createMiddleware<WorkspaceContext>(async (c, next) => {
    const workspaceId = c.req.param(WORKSPACE_ID_PARAM);
    if (!workspaceId || workspaceId !== workspaceId.toLowerCase()) return notFound(c);
    await next();
    return undefined;
  });
  const requireEnabled = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (!enabled)
      return jsonError(
        c,
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE,
        'Registered writer is unavailable.'
      );
    await next();
    return undefined;
  });
  const jsonType = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json')
      return jsonError(
        c,
        415,
        API_ERROR_CODES.MALFORMED_REQUEST,
        'Send a JSON registered writer request.'
      );
    await next();
    return undefined;
  });

  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/operation-recovery`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error instanceof OperationRecoveryError) {
        if (error.kind === 'forbidden') return forbidden(c);
        if (error.kind === 'invalid') return invalid(c);
        return unavailable(c);
      }
      // Domain error detail could contain business/customer data. No evidence of non-commit is returned.
      if (error instanceof HTTPException)
        return c.json(
          { error: { code: ERROR_CODES.HTTP_ERROR, message: 'Request failed' } },
          error.status
        );
      return c.json(
        {
          error: { code: ERROR_CODES.INTERNAL_ERROR, message: 'Registered writer request failed.' },
        },
        500
      );
    })
    .use(
      '/dispatch',
      privateResponse,
      noQuery,
      requireAuth(getSessionUser),
      canonicalWorkspace,
      requireWorkspace(findMembership),
      requireEnabled,
      jsonType
    )
    .post(
      '/dispatch',
      bodyLimit({
        maxSize: 256 * 1024,
        onError: (c) =>
          jsonError(
            c,
            413,
            API_ERROR_CODES.PAYLOAD_TOO_LARGE,
            'Invalid registered writer request.'
          ),
      }),
      requireJsonBody,
      zValidator('json', registeredWriterRequestSchema, (r, c) => {
        if (!r.success) return invalid(c);
        return undefined;
      }),
      async (c) => {
        const command = c.req.valid('json');
        const scope = c.get('workspace');
        const actor: RecoveryActor = {
          workspaceId: scope.workspaceId,
          memberId: scope.memberId,
          userId: c.get('user').id,
          permissions: scope.permissions,
        };
        if (command.expectedMemberId !== actor.memberId) return notFound(c);
        const permission = requiredRecoveryPermission(command.kind);
        // Each writer re-proves the actor and required permission within its transaction.
        const current = await findMembership(actor.workspaceId, actor.userId);
        const fresh = await getSessionUser(c.req.raw.headers);
        if (fresh?.id !== actor.userId) return unauthorized(c);
        if (current?.memberId !== actor.memberId) return notFound(c);
        if (!isWorkspaceRole(current.role) || !roleHasPermission(current.role, permission))
          return forbidden(c);
        const token = { operationId: command.operationId, fingerprint: command.fingerprint };
        if (isKindEnabled(command.kind) !== true)
          return jsonError(
            c,
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE,
            'Registered writer is unavailable.'
          );
        await dispatch(db, actor, command);
        const after = await findMembership(actor.workspaceId, actor.userId);
        const afterSession = await getSessionUser(c.req.raw.headers);
        if (afterSession?.id !== actor.userId) return unauthorized(c);
        if (after?.memberId !== actor.memberId) return notFound(c);
        if (!isWorkspaceRole(after.role) || !roleHasPermission(after.role, permission))
          return forbidden(c);
        const ack: RegisteredWriterAck = {
          ...token,
          workspaceId: actor.workspaceId,
          memberId: actor.memberId,
          kind: command.kind,
          ack: 'dispatched',
        };
        return c.json(ack, 200);
      }
    );
}

export type RegisteredWriterAppType = ReturnType<typeof createRegisteredWriterRoutes>;
