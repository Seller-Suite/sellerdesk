import { zValidator } from '@hono/zod-validator';
import {
  addCustomerTagInputSchema,
  API_ERROR_CODES,
  CUSTOMER_TAG_MEMBER_HEADER,
  CUSTOMER_TAG_USER_HEADER,
  CUSTOMER_TAG_VERSION_CONFLICT,
  customerTagClaimSchema,
  customerTagPageQuerySchema,
  isWorkspaceRole,
  removeCustomerTagInputSchema,
  roleHasPermission,
} from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';

import { AUTH_MESSAGES, ERROR_CODES, PRIVATE_CACHE_CONTROL } from '../../middleware/constants';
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
import {
  TAG_MAX_BODY_BYTES,
  TAG_MESSAGES,
  TAG_READ_PERMISSION,
  TAG_WRITE_PERMISSION,
} from './constants';
import { CustomerTagError } from './errors';
import { addCustomerTag, listCustomerTags, listWorkspaceTags, removeCustomerTag } from './service';
import type { TagRequestActor } from './types';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  writesEnabled?: boolean;
};

/** Request claims can only narrow the actual middleware-resolved actor. */
function actorFor(c: Context<WorkspaceContext>): TagRequestActor {
  const scope = c.get('workspace');
  return {
    workspaceId: scope.workspaceId,
    memberId: scope.memberId,
    userId: c.get('user').id,
    permissions: scope.permissions,
  };
}

/** Staged customer tag router. Not mounted by createApp; edits remain explicitly default-off.
 * All paths match the documented inbox customer-tag flow; assigned-tag GET is a recovery/read projection. */
export function createCustomerTagsRoutes({
  db,
  getSessionUser,
  findMembership,
  writesEnabled = false,
}: Dependencies) {
  const requireExpectedActor = createMiddleware<WorkspaceContext>(async (c, next) => {
    const claim = customerTagClaimSchema.safeParse({
      expectedMemberId: c.req.header(CUSTOMER_TAG_MEMBER_HEADER),
      expectedUserId: c.req.header(CUSTOMER_TAG_USER_HEADER),
    });
    const actor = actorFor(c);
    if (
      !claim.success ||
      claim.data.expectedMemberId !== actor.memberId ||
      claim.data.expectedUserId !== actor.userId
    ) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }
    await next();
    return undefined;
  });
  const requireWrites = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (!writesEnabled)
      return jsonError(c, 503, API_ERROR_CODES.SERVICE_UNAVAILABLE, TAG_MESSAGES.disabled);
    await next();
    return undefined;
  });
  /** After the locked snapshot and before releasing data, revalidate the same live membership/user. */
  async function revalidate(c: Context<WorkspaceContext>, actor: TagRequestActor, write: boolean) {
    const current = await findMembership(actor.workspaceId, actor.userId);
    const fresh = await getSessionUser(c.req.raw.headers);
    if (fresh?.id !== actor.userId)
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    if (current?.memberId !== actor.memberId)
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    if (
      !isWorkspaceRole(current.role) ||
      !roleHasPermission(current.role, TAG_READ_PERMISSION) ||
      (write && !roleHasPermission(current.role, TAG_WRITE_PERMISSION))
    ) {
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, TAG_MESSAGES.forbidden);
    }
    return undefined;
  }
  /** Refuse an old session before beginning a mutation; the service then locks the exact actor. */
  async function freshSession(c: Context<WorkspaceContext>, actor: TagRequestActor) {
    const user = await getSessionUser(c.req.raw.headers);
    return user?.id === actor.userId
      ? undefined
      : jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
  }
  const auth = requireAuth(getSessionUser);
  const membership = requireWorkspace(findMembership);
  const readPermission = requirePermission(TAG_READ_PERMISSION);
  const writePermission = requirePermission(TAG_WRITE_PERMISSION);
  /** Set no-store before validating the untrusted header/body, even on errors. */
  const privateResponse = createMiddleware<WorkspaceContext>(async (c, next) => {
    c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
    await next();
  });
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/inbox`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (error instanceof CustomerTagError) {
        if (error.kind === 'version_conflict')
          return c.json(
            { error: { code: CUSTOMER_TAG_VERSION_CONFLICT, message: TAG_MESSAGES.conflict } },
            409
          );
        if (error.kind === 'not_found')
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, TAG_MESSAGES.unavailable);
        if (error.kind === 'forbidden')
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, TAG_MESSAGES.forbidden);
        return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, TAG_MESSAGES.invalid);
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
    .use('/customer-tags', privateResponse, auth, membership, requireExpectedActor, readPermission)
    .use(
      '/customers/:customerId/tags',
      privateResponse,
      auth,
      membership,
      requireExpectedActor,
      readPermission
    )
    .use(
      '/customers/:customerId/tags/:tagId',
      privateResponse,
      auth,
      membership,
      requireExpectedActor,
      readPermission
    )
    .get(
      '/customer-tags',
      zValidator('query', customerTagPageQuerySchema, (r, c) => {
        if (!r.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, TAG_MESSAGES.invalid);
        return undefined;
      }),
      async (c) => {
        const actor = actorFor(c);
        const page = await listWorkspaceTags(db, { actor, cursor: c.req.valid('query').cursor });
        const refused = await revalidate(c, actor, false);
        return refused ?? c.json(page, 200);
      }
    )
    .get(
      '/customers/:customerId/tags',
      zValidator('query', customerTagPageQuerySchema, (r, c) => {
        if (!r.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, TAG_MESSAGES.invalid);
        return undefined;
      }),
      async (c) => {
        const actor = actorFor(c);
        const page = await listCustomerTags(db, {
          actor,
          customerId: c.req.param('customerId'),
          cursor: c.req.valid('query').cursor,
        });
        const refused = await revalidate(c, actor, false);
        return refused ?? c.json(page, 200);
      }
    )
    .post(
      '/customers/:customerId/tags',
      writePermission,
      requireWrites,
      bodyLimit({
        maxSize: TAG_MAX_BODY_BYTES,
        onError: (c) => jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, TAG_MESSAGES.invalid),
      }),
      requireJsonBody,
      zValidator('json', addCustomerTagInputSchema, (r, c) => {
        if (!r.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, TAG_MESSAGES.invalid);
        return undefined;
      }),
      async (c) => {
        const actor = actorFor(c);
        const unavailable = await freshSession(c, actor);
        if (unavailable) return unavailable;
        const result = await addCustomerTag(db, {
          actor,
          customerId: c.req.param('customerId'),
          input: c.req.valid('json'),
        });
        const refused = await revalidate(c, actor, true);
        return refused ?? c.json(result, 200);
      }
    )
    .delete(
      '/customers/:customerId/tags/:tagId',
      writePermission,
      requireWrites,
      bodyLimit({
        maxSize: TAG_MAX_BODY_BYTES,
        onError: (c) => jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, TAG_MESSAGES.invalid),
      }),
      requireJsonBody,
      zValidator('json', removeCustomerTagInputSchema, (r, c) => {
        if (!r.success)
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, TAG_MESSAGES.invalid);
        return undefined;
      }),
      async (c) => {
        const actor = actorFor(c);
        const unavailable = await freshSession(c, actor);
        if (unavailable) return unavailable;
        const result = await removeCustomerTag(
          db,
          { actor, customerId: c.req.param('customerId'), input: c.req.valid('json') },
          c.req.param('tagId')
        );
        const refused = await revalidate(c, actor, true);
        return refused ?? c.json(result, 200);
      }
    );
}
export type CustomerTagsAppType = ReturnType<typeof createCustomerTagsRoutes>;
