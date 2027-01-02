import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  MEMBER_ADMIN_ERROR_CODES,
  changeMemberRoleInputSchema,
  removeMemberInputSchema,
  permissionsForRole,
  WorkspaceRole,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';

import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { MEMBERS_ROUTE_SEGMENT, MEMBER_ADMIN_MESSAGES } from './constants';
import { MemberAdminError } from './errors';
import type { WorkspaceMemberRoutesDependencies } from './types';

const memberIdSchema = z.uuid();
const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';

/** A new mounted caller supplies its expected acting membership. It can only narrow the actor
 * already resolved by requireWorkspace. Legacy callers may omit it. */
const requireExpectedMember = createMiddleware<WorkspaceContext>(async (c, next) => {
  const expected = c.req.header(EXPECTED_MEMBER_HEADER);
  if (
    expected !== undefined &&
    (!memberIdSchema.safeParse(expected).success || expected !== c.get('workspace').memberId)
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

/** Builds the member-specific error envelope for the codes the shared error list does not hold. */
function memberConflict(c: Context, code: string, message: string) {
  return c.json({ error: { code, message } }, 409);
}

/** Turns a refused administration request into its HTTP answer; anything else is not ours and propagates. */
function toMemberAdminResponse(c: Context, error: unknown) {
  if (!(error instanceof MemberAdminError)) {
    throw error;
  }
  switch (error.kind) {
    case 'unauthenticated':
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    case 'forbidden':
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    case 'not_a_member':
    case 'workspace_unavailable':
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    case 'member_not_found':
      return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, MEMBER_ADMIN_MESSAGES.MEMBER_NOT_FOUND);
    case 'version_conflict':
      return memberConflict(
        c,
        MEMBER_ADMIN_ERROR_CODES.VERSION_CONFLICT,
        MEMBER_ADMIN_MESSAGES.VERSION_CONFLICT
      );
    case 'last_owner_protected':
      return memberConflict(
        c,
        MEMBER_ADMIN_ERROR_CODES.LAST_OWNER_PROTECTED,
        MEMBER_ADMIN_MESSAGES.LAST_OWNER_PROTECTED
      );
    case 'idempotency_conflict':
      return jsonError(
        c,
        409,
        API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
        MEMBER_ADMIN_MESSAGES.IDEMPOTENCY_CONFLICT
      );
    case 'role_unchanged':
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        MEMBER_ADMIN_MESSAGES.VALIDATION_FAILED,
        { role: MEMBER_ADMIN_MESSAGES.ROLE_UNCHANGED }
      );
  }
}

/** Answers the 422 for a body that fails a schema, naming each field. */
function bodyValidationHandler(
  result: { success: boolean; error?: { issues: Parameters<typeof toFieldMessages>[0] } },
  c: Context
) {
  if (!result.success && result.error) {
    return jsonError(
      c,
      422,
      API_ERROR_CODES.VALIDATION_FAILED,
      MEMBER_ADMIN_MESSAGES.VALIDATION_FAILED,
      toFieldMessages(result.error.issues)
    );
  }
  return undefined;
}

/** Reads the required idempotency key and the path member id, or returns the 422 or 404 answer for a bad one. */
function readWriteInputs(c: Context) {
  const idempotencyKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
  if (idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return {
      response: jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        MEMBER_ADMIN_MESSAGES.VALIDATION_FAILED,
        { [IDEMPOTENCY_KEY_HEADER]: MEMBER_ADMIN_MESSAGES.IDEMPOTENCY_KEY_REQUIRED }
      ),
    };
  }
  const memberId = memberIdSchema.safeParse(c.req.param('memberId'));
  if (!memberId.success) {
    return {
      response: jsonError(
        c,
        404,
        API_ERROR_CODES.NOT_FOUND,
        MEMBER_ADMIN_MESSAGES.MEMBER_NOT_FOUND
      ),
    };
  }
  return { idempotencyKey, targetMemberId: memberId.data };
}

/**
 * Mounts the member-administration endpoints under a workspace: a roster with per-member capabilities, a
 * role change and a removal or leave. Tenant, acting member and permissions come from the validated session
 * and live membership; the path member id is the only member input. Writes answer 503 while the rollout
 * gate is off, before any body is read or query run.
 */
export function createWorkspaceMemberRoutes({
  getSessionUser,
  findMembership,
  readMemberRoster,
  changeMemberRole,
  removeMember,
  writesEnabled,
  stagedRoleOnly,
}: WorkspaceMemberRoutesDependencies) {
  // A role-only stage never opens the legacy removal/leave gate, even if a caller
  // inadvertently supplies a positive legacy flag. The normal composition is unchanged.
  const roleEnabled = stagedRoleOnly ? stagedRoleOnly.enabled === true : writesEnabled;
  const requireWritesEnabled = (enabled: boolean) =>
    createMiddleware<WorkspaceContext>(async (c, next) => {
      if (!enabled) {
        return jsonError(
          c,
          503,
          API_ERROR_CODES.SERVICE_UNAVAILABLE,
          MEMBER_ADMIN_MESSAGES.WRITES_DISABLED
        );
      }
      await next();
      return undefined;
    });

  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${MEMBERS_ROUTE_SEGMENT}`)
    .use('*', requireAuth(getSessionUser))
    .use('*', requireWorkspace(findMembership))
    .get('/management', requireExpectedMember, requirePermission('members.view'), async (c) => {
      try {
        // Tenant, member, user and permissions come from the validated session and live membership.
        const { workspaceId, memberId, role, permissions } = c.get('workspace');
        const actorUserId = c.get('user').id;
        const staged = stagedRoleOnly
          ? await stagedRoleOnly.capture(c.req.raw.headers, actorUserId)
          : undefined;
        if (stagedRoleOnly && !c.req.header(EXPECTED_MEMBER_HEADER))
          throw new MemberAdminError('not_a_member');
        if (stagedRoleOnly && !staged) throw new MemberAdminError('unauthenticated');
        const result = await readMemberRoster({
          workspaceId,
          actorMemberId: memberId,
          actorUserId,
          permissions,
          writesEnabled: roleEnabled,
        });
        if (staged) {
          const current = await staged.verifyRoster({ workspaceId, memberId, role });
          if (current === 'no_session') throw new MemberAdminError('unauthenticated');
          if (
            current === 'no_member' ||
            result.workspaceId !== workspaceId ||
            result.currentMemberId !== memberId
          )
            throw new MemberAdminError('not_a_member');
          if (current !== 'active') throw new MemberAdminError('forbidden');
          // The existing role matrix still decides assignability. The stage only narrows it:
          // no ownership changes, self-demotion, removal or leaving are in this flow.
          return c.json(
            {
              ...result,
              writesEnabled: roleEnabled,
              members: result.members.map((member) => ({
                ...member,
                canRemove: false,
                assignableRoles:
                  roleEnabled && !member.isCurrent && member.role !== WorkspaceRole.OWNER
                    ? member.assignableRoles.filter(
                        (candidate) => candidate !== WorkspaceRole.OWNER
                      )
                    : [],
              })),
            },
            200
          );
        }
        // The repeatable-read snapshot can finish after revocation or a member/role replacement.
        // Revalidate the same actor and original request headers before releasing its private names.
        const membership = await findMembership(workspaceId, actorUserId);
        const freshUser = await getSessionUser(c.req.raw.headers);
        if (freshUser?.id !== actorUserId) {
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        }
        if (
          membership?.memberId !== memberId ||
          result.workspaceId !== workspaceId ||
          result.currentMemberId !== memberId
        ) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        }
        if (
          membership.role !== role ||
          !permissionsForRole(membership.role).includes('members.view')
        ) {
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        }
        return c.json(result, 200);
      } catch (error) {
        return toMemberAdminResponse(c, error);
      }
    })
    .patch(
      '/:memberId',
      requireWritesEnabled(roleEnabled),
      requireExpectedMember,
      requirePermission('members.manage'),
      requireJsonBody,
      zValidator('json', changeMemberRoleInputSchema, bodyValidationHandler),
      async (c) => {
        const inputs = readWriteInputs(c);
        if ('response' in inputs) {
          return inputs.response;
        }
        try {
          const { workspaceId, memberId, role } = c.get('workspace');
          if (stagedRoleOnly) {
            if (!c.req.header(EXPECTED_MEMBER_HEADER)) throw new MemberAdminError('not_a_member');
            const actorUserId = c.get('user').id;
            const staged = await stagedRoleOnly.capture(c.req.raw.headers, actorUserId);
            if (!staged) throw new MemberAdminError('unauthenticated');
            const result = await staged.change(
              {
                workspaceId,
                actorMemberId: memberId,
                actorUserId,
                idempotencyKey: inputs.idempotencyKey,
                targetMemberId: inputs.targetMemberId,
                input: c.req.valid('json'),
              },
              role
            );
            return c.json(result, 200);
          }
          const freshUser = await getSessionUser(c.req.raw.headers);
          if (freshUser?.id !== c.get('user').id) {
            return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
          }
          const result = await changeMemberRole({
            workspaceId,
            actorMemberId: memberId,
            actorUserId: c.get('user').id,
            idempotencyKey: inputs.idempotencyKey,
            targetMemberId: inputs.targetMemberId,
            input: c.req.valid('json'),
          });
          return c.json(result, 200);
        } catch (error) {
          return toMemberAdminResponse(c, error);
        }
      }
    )
    .post(
      '/:memberId/remove',
      requireWritesEnabled(writesEnabled && !stagedRoleOnly),
      requireExpectedMember,
      requireJsonBody,
      zValidator('json', removeMemberInputSchema, bodyValidationHandler),
      async (c) => {
        const inputs = readWriteInputs(c);
        if ('response' in inputs) {
          return inputs.response;
        }
        try {
          const { workspaceId, memberId } = c.get('workspace');
          const freshUser = await getSessionUser(c.req.raw.headers);
          if (freshUser?.id !== c.get('user').id) {
            return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
          }
          const result = await removeMember({
            workspaceId,
            actorMemberId: memberId,
            actorUserId: c.get('user').id,
            idempotencyKey: inputs.idempotencyKey,
            targetMemberId: inputs.targetMemberId,
            input: c.req.valid('json'),
          });
          return c.json(result, 200);
        } catch (error) {
          return toMemberAdminResponse(c, error);
        }
      }
    );
}
