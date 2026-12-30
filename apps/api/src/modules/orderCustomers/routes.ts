import { zValidator } from '@hono/zod-validator';
import { API_ERROR_CODES, customerPickerBodySchema } from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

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
import { OrderRequestError } from '../orders/errors';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import {
  CUSTOMER_PICKER_MAX_BODY_BYTES,
  CUSTOMER_PICKER_MESSAGE,
  CUSTOMER_PICKER_PERMISSIONS,
  CUSTOMER_PICKER_ROUTE,
} from './constants';
import type { CustomerPickerReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  searchCustomers: CustomerPickerReader;
  createEnabled: boolean;
};

/** Mounts the private customer picker; it is read-only but remains off until order creation is enabled. */
export function createOrderCustomerRoutes({
  getSessionUser,
  findMembership,
  searchCustomers,
  createEnabled,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${CUSTOMER_PICKER_ROUTE}`)
    .onError((error, c) => {
      if (!(error instanceof OrderRequestError)) throw error;
      if (error.kind === 'forbidden') {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_PICKER_MESSAGE.forbidden);
      }
      if (error.kind === 'validation_failed') {
        return jsonError(
          c,
          422,
          API_ERROR_CODES.VALIDATION_FAILED,
          CUSTOMER_PICKER_MESSAGE.invalid
        );
      }
      throw error;
    })
    .use(
      '/search',
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        await next();
      },
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission(CUSTOMER_PICKER_PERMISSIONS[0]),
      requirePermission(CUSTOMER_PICKER_PERMISSIONS[1]),
      requirePermission(CUSTOMER_PICKER_PERMISSIONS[2])
    )
    .post(
      '/search',
      async (c, next) => {
        if (!createEnabled) {
          return jsonError(
            c,
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE,
            CUSTOMER_PICKER_MESSAGE.disabled
          );
        }
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_PICKER_MESSAGE.invalid
          );
        }
        await next();
        return undefined;
      },
      bodyLimit({ maxSize: CUSTOMER_PICKER_MAX_BODY_BYTES }),
      requireJsonBody,
      zValidator('json', customerPickerBodySchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_PICKER_MESSAGE.invalid
          );
        }
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        return c.json(
          await searchCustomers({
            workspaceId,
            memberId,
            userId: c.get('user').id,
            permissions,
            body: c.req.valid('json'),
          })
        );
      }
    );
}
