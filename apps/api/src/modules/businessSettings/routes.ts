import { zValidator } from '@hono/zod-validator';
import { API_ERROR_CODES, updateBusinessSettingsInputSchema } from '@repo/contracts';
import { Hono, type Context } from 'hono';

import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type { WorkspaceContext } from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import {
  BUSINESS_SETTINGS_MESSAGES,
  BUSINESS_SETTINGS_PERMISSION,
  BUSINESS_SETTINGS_ROUTE_SEGMENT,
} from './constants';
import type { BusinessSettingsDependencies, SettingsActor } from './types';

/** Reads the caller the middleware authorized; the service re-checks all of it against the database before touching data. */
function toActor(c: Context<WorkspaceContext>): SettingsActor {
  const { workspaceId, memberId, permissions } = c.get('workspace');
  return { workspaceId, actorUserId: c.get('user').id, actorMemberId: memberId, permissions };
}

/** Answers a fresh authorization refusal: 403 for a member who lost the permission, 404 for someone who is no longer a member. */
function refuse(c: Context<WorkspaceContext>, status: 'forbidden' | 'not_found') {
  return status === 'forbidden'
    ? jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, BUSINESS_SETTINGS_MESSAGES.FORBIDDEN)
    : jsonError(c, 404, API_ERROR_CODES.WORKSPACE_NOT_FOUND, BUSINESS_SETTINGS_MESSAGES.NOT_FOUND);
}

/**
 * Mounts the authenticated business settings read and update under a workspace. Both need the
 * `workspace.settings` permission, so a member without it learns nothing; the workspace comes
 * from the checked path, never from the body. requireAuth already marks responses `private, no-store`.
 */
export function createBusinessSettingsRoutes({
  getSessionUser,
  findMembership,
  readBusinessSettings,
  updateBusinessSettings,
}: BusinessSettingsDependencies) {
  const path = `${WORKSPACES_BASE_PATH}/:workspaceId/${BUSINESS_SETTINGS_ROUTE_SEGMENT}`;
  return new Hono<WorkspaceContext>()
    .use(path, requireAuth(getSessionUser), requireWorkspace(findMembership))
    .use(path, requirePermission(BUSINESS_SETTINGS_PERMISSION))
    .get(path, async (c) => {
      const result = await readBusinessSettings(toActor(c));
      if (result.status !== 'ok') return refuse(c, result.status);
      return c.json({ settings: result.settings }, 200);
    })
    .patch(
      path,
      requireJsonBody,
      zValidator('json', updateBusinessSettingsInputSchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            BUSINESS_SETTINGS_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        const result = await updateBusinessSettings({
          ...toActor(c),
          input: c.req.valid('json'),
        });

        if (result.status === 'conflict') {
          return jsonError(
            c,
            409,
            API_ERROR_CODES.SETTINGS_VERSION_CONFLICT,
            BUSINESS_SETTINGS_MESSAGES.VERSION_CONFLICT
          );
        }
        if (result.status === 'forbidden' || result.status === 'not_found') {
          return refuse(c, result.status);
        }
        return c.json({ settings: result.settings }, 200);
      }
    );
}
