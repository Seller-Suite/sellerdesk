import { API_ERROR_CODES, permissionsForRole } from '@repo/contracts';
import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';

import { AUTH_MESSAGES, WORKSPACE_ID_PARAM } from './constants';
import type { WorkspaceContext, WorkspaceMembershipFinder } from './types';
import { jsonError } from './utils';

const workspaceIdSchema = z.uuid();

/** Loads the caller's active membership for the workspace in the path; anything else is 404, so existence never leaks. */
export function requireWorkspace(
  findMembership: WorkspaceMembershipFinder
): MiddlewareHandler<WorkspaceContext> {
  return async (c, next) => {
    const parsedId = workspaceIdSchema.safeParse(c.req.param(WORKSPACE_ID_PARAM));
    const membership = parsedId.success
      ? await findMembership(parsedId.data, c.get('user').id)
      : null;

    if (!parsedId.success || !membership) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }

    c.set('workspace', {
      workspaceId: parsedId.data,
      memberId: membership.memberId,
      role: membership.role,
      permissions: permissionsForRole(membership.role),
      ...(membership.currency !== undefined ? { currency: membership.currency } : {}),
    });
    return next();
  };
}
