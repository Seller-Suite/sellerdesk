import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  isWorkspaceRole,
  operationRecoveryPrepareRequestSchema,
  operationRecoveryReconcileRequestSchema,
  roleHasPermission,
  type OperationRecoveryKind,
  type OperationRecoveryResponse,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

import { AUTH_MESSAGES, ERROR_CODES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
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

import {
  OperationRecoveryError,
  requiredRecoveryPermission,
  type OperationRecoveryServices,
  type RecoveryActor,
} from './boundary';

type Dependencies = OperationRecoveryServices & {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** Only a verified synthetic test or explicitly reviewed all-writer integration may enable the route. */
  enabled?: boolean;
  /** Stop new prepares while preserving existing receipt resolution; cannot override disabled. */
  prepareEnabled?: boolean;
  /** Optional trusted per-kind write gate; never applied to status or fence. */
  isPrepareKindEnabled?: (kind: OperationRecoveryKind) => boolean;
};

/** Read only trusted middleware identity and permissions; claim fields are preconditions. */
function actorFor(c: Context<WorkspaceContext>): RecoveryActor {
  const scope = c.get('workspace');
  return {
    workspaceId: scope.workspaceId,
    memberId: scope.memberId,
    userId: c.get('user').id,
    permissions: scope.permissions,
  };
}

/**
 * Staged, unmounted operation recovery routes. The status POST carries private tokens only in the
 * body, not URLs. Do not enable any endpoint until all corresponding writers use the common atomic
 * receipt and fence (including delayed legacy submissions).
 */
export function createOperationRecoveryRoutes({
  db,
  getSessionUser,
  findMembership,
  prepareOperation,
  readOperationStatus,
  fenceOperation,
  enabled = false,
  prepareEnabled = enabled,
  isPrepareKindEnabled = () => false,
}: Dependencies) {
  const privateResponse = createMiddleware<WorkspaceContext>(async (c, next) => {
    c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    await next();
  });
  const requireEnabled = (allowed: boolean) =>
    createMiddleware<WorkspaceContext>(async (c, next) => {
      if (!allowed) {
        return jsonError(
          c,
          503,
          API_ERROR_CODES.SERVICE_UNAVAILABLE,
          'Operation recovery is unavailable.'
        );
      }
      await next();
      return undefined;
    });
  const invalid = (c: Context) =>
    jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, 'Invalid operation recovery request.');
  /** Never interpret or retain a token in the URL; accept the strict JSON media type only. */
  const requireNoQuery = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (new URL(c.req.url).search !== '') return invalid(c);
    await next();
    return undefined;
  });
  const requireJsonType = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (
      c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
    ) {
      return jsonError(c, 415, API_ERROR_CODES.MALFORMED_REQUEST, 'Send a JSON recovery request.');
    }
    await next();
    return undefined;
  });
  const notFound = (c: Context<WorkspaceContext>) =>
    jsonError(c, 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND, AUTH_MESSAGES.WORKSPACE_NOT_FOUND);
  const unauthorized = (c: Context<WorkspaceContext>) =>
    jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
  const forbidden = (c: Context<WorkspaceContext>) =>
    jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);

  /** No known receipt may leave after session/member/permission retirement during the operation. */
  async function release(
    c: Context<WorkspaceContext>,
    actor: RecoveryActor,
    result: OperationRecoveryResponse
  ) {
    const current = await findMembership(actor.workspaceId, actor.userId);
    const fresh = await getSessionUser(c.req.raw.headers);
    if (fresh?.id !== actor.userId) return unauthorized(c);
    if (current?.memberId !== actor.memberId) return notFound(c);
    if (!isWorkspaceRole(current.role)) return forbidden(c);
    if (
      result.status !== 'unknown' &&
      !roleHasPermission(current.role, requiredRecoveryPermission(result.kind))
    )
      return forbidden(c);
    return c.json(result, 200);
  }

  return (
    new Hono<WorkspaceContext>()
      .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/operation-recovery`)
      .onError((error, c) => {
        c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
        if (error instanceof OperationRecoveryError) {
          if (error.kind === 'forbidden') return forbidden(c);
          if (error.kind === 'invalid') return invalid(c);
          return jsonError(
            c,
            409,
            API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            'Operation recovery is unavailable.'
          );
        }
        if (error instanceof HTTPException)
          return c.json(
            { error: { code: ERROR_CODES.HTTP_ERROR, message: 'Request failed' } },
            error.status
          );
        return c.json(
          { error: { code: ERROR_CODES.INTERNAL_ERROR, message: 'Something went wrong' } },
          500
        );
      })
      // Scope middleware to our exact routes so a separately staged dispatch router can coexist.
      .use(
        '/prepare',
        privateResponse,
        requireNoQuery,
        requireAuth(getSessionUser),
        requireWorkspace(findMembership),
        requireEnabled(enabled && prepareEnabled),
        requireJsonType
      )
      .use(
        '/status',
        privateResponse,
        requireNoQuery,
        requireAuth(getSessionUser),
        requireWorkspace(findMembership),
        requireEnabled(enabled),
        requireJsonType
      )
      .use(
        '/fence',
        privateResponse,
        requireNoQuery,
        requireAuth(getSessionUser),
        requireWorkspace(findMembership),
        requireEnabled(enabled),
        requireJsonType
      )
      .post(
        '/prepare',
        bodyLimit({
          maxSize: 2048,
          onError: (c) =>
            jsonError(
              c,
              413,
              API_ERROR_CODES.PAYLOAD_TOO_LARGE,
              'Invalid operation recovery request.'
            ),
        }),
        requireJsonBody,
        zValidator('json', operationRecoveryPrepareRequestSchema, (r, c) => {
          if (!r.success) return invalid(c);
          return undefined;
        }),
        async (c) => {
          const actor = actorFor(c);
          const { expectedMemberId, kind, ...token } = c.req.valid('json');
          if (expectedMemberId !== actor.memberId) return notFound(c);
          const fresh = await getSessionUser(c.req.raw.headers);
          if (fresh?.id !== actor.userId) return unauthorized(c);
          if (isPrepareKindEnabled(kind) !== true)
            return jsonError(
              c,
              503,
              API_ERROR_CODES.SERVICE_UNAVAILABLE,
              'Operation recovery is unavailable.'
            );
          return release(c, actor, await prepareOperation(db, actor, kind, token));
        }
      )
      .post(
        '/status',
        bodyLimit({
          maxSize: 2048,
          onError: (c) =>
            jsonError(
              c,
              413,
              API_ERROR_CODES.PAYLOAD_TOO_LARGE,
              'Invalid operation recovery request.'
            ),
        }),
        requireJsonBody,
        zValidator('json', operationRecoveryReconcileRequestSchema, (r, c) => {
          if (!r.success) return invalid(c);
          return undefined;
        }),
        async (c) => {
          const actor = actorFor(c);
          const { expectedMemberId, ...token } = c.req.valid('json');
          if (expectedMemberId !== actor.memberId) return notFound(c);
          return release(c, actor, await readOperationStatus(db, actor, token));
        }
      )
      .post(
        '/fence',
        bodyLimit({
          maxSize: 2048,
          onError: (c) =>
            jsonError(
              c,
              413,
              API_ERROR_CODES.PAYLOAD_TOO_LARGE,
              'Invalid operation recovery request.'
            ),
        }),
        requireJsonBody,
        zValidator('json', operationRecoveryReconcileRequestSchema, (r, c) => {
          if (!r.success) return invalid(c);
          return undefined;
        }),
        async (c) => {
          const actor = actorFor(c);
          const { expectedMemberId, ...token } = c.req.valid('json');
          if (expectedMemberId !== actor.memberId) return notFound(c);
          const fresh = await getSessionUser(c.req.raw.headers);
          if (fresh?.id !== actor.userId) return unauthorized(c);
          return release(c, actor, await fenceOperation(db, actor, token));
        }
      )
  );
}

export type OperationRecoveryAppType = ReturnType<typeof createOperationRecoveryRoutes>;
