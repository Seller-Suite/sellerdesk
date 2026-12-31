import { API_ERROR_CODES } from '@repo/contracts';
import { Hono } from 'hono';
import { z } from 'zod';

import { requireAuth } from '../../middleware/requireAuth';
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
  CUSTOMER_PRIVACY_MESSAGES,
  CUSTOMER_PRIVACY_ROUTE,
  ERASURE_IMPACT_PERMISSION,
  ERASURE_IMPACT_SEGMENT,
} from './constants';
import { CustomerPrivacyRequestError } from './errors';
import type { ErasureImpactReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  readErasureImpact: ErasureImpactReader;
};

const customerIdSchema = z.uuid();

/**
 * Mounts the read-only customer erasure impact preview. It has no write gate because it writes nothing,
 * and it grants no erasure: the response always reports execution as not supported.
 */
export function createCustomerPrivacyRoutes({
  getSessionUser,
  findMembership,
  readErasureImpact,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${CUSTOMER_PRIVACY_ROUTE}`)
    .onError((error, c) => {
      if (!(error instanceof CustomerPrivacyRequestError)) throw error;
      if (error.kind === 'forbidden') {
        return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_PRIVACY_MESSAGES.forbidden);
      }
      return jsonError(
        c,
        404,
        API_ERROR_CODES.NOT_FOUND,
        CUSTOMER_PRIVACY_MESSAGES.customerNotFound
      );
    })
    .use(
      '*',
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        await next();
      },
      requireAuth(getSessionUser),
      requireWorkspace(findMembership)
    )
    .get(
      `/:customerId/${ERASURE_IMPACT_SEGMENT}`,
      requirePermission(ERASURE_IMPACT_PERMISSION),
      async (c) => {
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_PRIVACY_MESSAGES.invalidRequest
          );
        }
        const customerId = customerIdSchema.safeParse(c.req.param('customerId'));
        if (!customerId.success) {
          return jsonError(
            c,
            404,
            API_ERROR_CODES.NOT_FOUND,
            CUSTOMER_PRIVACY_MESSAGES.customerNotFound
          );
        }
        const { workspaceId, memberId, role, permissions } = c.get('workspace');
        return c.json(
          await readErasureImpact({
            userId: c.get('user').id,
            workspaceId,
            memberId,
            role,
            permissions,
            customerId: customerId.data.toLowerCase(),
          }),
          200
        );
      }
    );
}
