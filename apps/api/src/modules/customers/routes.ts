import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CUSTOMER_DIRECTORY_ROUTE,
  customerDirectoryListBodySchema,
  roleHasPermission,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { AUTH_MESSAGES } from '../../middleware/constants';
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
  CUSTOMER_DIRECTORY_MAX_BODY_BYTES,
  CUSTOMER_DIRECTORY_MESSAGE,
  CUSTOMER_DIRECTORY_ORDERS_PERMISSION,
  CUSTOMER_DIRECTORY_READ_PERMISSION,
} from './constants';
import { CustomerDirectoryError } from './errors';
import type { CustomerDirectoryDetailReader, CustomerDirectoryLister } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  listCustomers: CustomerDirectoryLister;
  readCustomer: CustomerDirectoryDetailReader;
};

const customerIdSchema = z.uuid();

/** Mounts the read-only customer directory; there is no write route, and nothing is cacheable. */
export function createCustomerDirectoryRoutes({
  getSessionUser,
  findMembership,
  listCustomers,
  readCustomer,
}: Dependencies) {
  /** A repeatable-read snapshot may outlive the actor. Recheck the original header-bound user and
   * active member before releasing private rows, including any order data the snapshot contains. */
  async function authorizeResponse(c: Context<WorkspaceContext>, includesOrders = false) {
    const userId = c.get('user').id;
    const { workspaceId, memberId, role, permissions } = c.get('workspace');
    const current = await getSessionUser(c.req.raw.headers);
    if (current?.id !== userId) {
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    }
    const membership = await findMembership(workspaceId, userId);
    // A sign-out or account change can happen while the final membership lookup waits.
    if ((await getSessionUser(c.req.raw.headers))?.id !== userId) {
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    }
    if (membership?.memberId !== memberId) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }
    if (
      membership.role !== role ||
      !roleHasPermission(membership.role, CUSTOMER_DIRECTORY_READ_PERMISSION) ||
      (includesOrders &&
        (!permissions.includes(CUSTOMER_DIRECTORY_ORDERS_PERMISSION) ||
          !roleHasPermission(membership.role, CUSTOMER_DIRECTORY_ORDERS_PERMISSION)))
    ) {
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_DIRECTORY_MESSAGE.forbidden);
    }
    return null;
  }

  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${CUSTOMER_DIRECTORY_ROUTE}`)
    .onError((error, c) => {
      if (!(error instanceof CustomerDirectoryError)) throw error;
      if (error.kind === 'forbidden') {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_DIRECTORY_MESSAGE.forbidden);
      }
      if (error.kind === 'not_found') {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, CUSTOMER_DIRECTORY_MESSAGE.notFound);
      }
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        CUSTOMER_DIRECTORY_MESSAGE.invalid
      );
    })
    .use(
      '*',
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        // Search text and cursors belong in the body; any query string is refused unread.
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_DIRECTORY_MESSAGE.invalid
          );
        }
        await next();
        return undefined;
      },
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission(CUSTOMER_DIRECTORY_READ_PERMISSION)
    )
    .post(
      '/search',
      // The body schema is all-optional, so a non-JSON content type must not slip past validation as an empty list request.
      async (c, next) => {
        if (!c.req.header('content-type')?.toLowerCase().startsWith('application/json')) {
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        }
        await next();
        return undefined;
      },
      bodyLimit({ maxSize: CUSTOMER_DIRECTORY_MAX_BODY_BYTES }),
      requireJsonBody,
      zValidator('json', customerDirectoryListBodySchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_DIRECTORY_MESSAGE.invalid
          );
        }
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const page = await listCustomers({
          workspaceId,
          memberId,
          userId: c.get('user').id,
          permissions,
          body: c.req.valid('json'),
        });
        const refusal = await authorizeResponse(c);
        return refusal ?? c.json(page);
      }
    )
    .get('/:customerId', async (c) => {
      const customerId = customerIdSchema.safeParse(c.req.param('customerId'));
      if (!customerId.success) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, CUSTOMER_DIRECTORY_MESSAGE.notFound);
      }
      const { workspaceId, memberId, permissions } = c.get('workspace');
      const detail = await readCustomer({
        workspaceId,
        memberId,
        userId: c.get('user').id,
        permissions,
        customerId: customerId.data,
      });
      const refusal = await authorizeResponse(c, detail.orders !== null);
      return refusal ?? c.json(detail);
    });
}
