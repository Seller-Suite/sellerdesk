import { API_ERROR_CODES, type Permission } from '@repo/contracts';
import type { MiddlewareHandler } from 'hono';

import { AUTH_MESSAGES } from './constants';
import type { WorkspaceContext } from './types';
import { jsonError } from './utils';

/** Requires the caller's workspace role to grant the permission; routes never compare role names. */
export function requirePermission(permission: Permission): MiddlewareHandler<WorkspaceContext> {
  return async (c, next) => {
    if (!c.get('workspace').permissions.includes(permission)) {
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    }
    return next();
  };
}
