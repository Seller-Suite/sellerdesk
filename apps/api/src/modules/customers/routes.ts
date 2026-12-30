import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  CUSTOMER_DIRECTORY_ROUTE,
  customerDirectoryListBodySchema,
} from '@repo/contracts';
import { Hono } from 'hono';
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
        return c.json(
          await listCustomers({
            workspaceId,
            memberId,
            userId: c.get('user').id,
            permissions,
            body: c.req.valid('json'),
          })
        );
      }
    )
    .get('/:customerId', async (c) => {
      const customerId = customerIdSchema.safeParse(c.req.param('customerId'));
      if (!customerId.success) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, CUSTOMER_DIRECTORY_MESSAGE.notFound);
      }
      const { workspaceId, memberId, permissions } = c.get('workspace');
      return c.json(
        await readCustomer({
          workspaceId,
          memberId,
          userId: c.get('user').id,
          permissions,
          customerId: customerId.data,
        })
      );
    });
}
