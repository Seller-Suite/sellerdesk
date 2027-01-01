import {
  API_ERROR_CODES,
  customerErasureImpactResponseSchema,
  permissionsForRole,
} from '@repo/contracts';
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { AUTH_MESSAGES } from '../../middleware/constants';
import { requireJsonBody } from '../../middleware/requireJsonBody';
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
const expectedMemberSchema = z.strictObject({ expectedMemberId: z.uuid() });

/**
 * Mounts the read-only customer erasure impact preview. It has no write gate because it writes nothing,
 * and it grants no erasure: the response always reports execution as not supported.
 */
export function createCustomerPrivacyRoutes({
  getSessionUser,
  findMembership,
  readErasureImpact,
}: Dependencies) {
  async function readCurrent(c: Context<WorkspaceContext>, expectedMemberId?: string) {
    if ([...new URL(c.req.url).searchParams].length) {
      return jsonError(
        c,
        422,
        API_ERROR_CODES.VALIDATION_FAILED,
        CUSTOMER_PRIVACY_MESSAGES.invalidRequest
      );
    }
    const customerId = customerIdSchema.safeParse(c.req.param('customerId'));
    if (!customerId.success)
      return jsonError(
        c,
        404,
        API_ERROR_CODES.NOT_FOUND,
        CUSTOMER_PRIVACY_MESSAGES.customerNotFound
      );
    const { workspaceId, memberId, role, permissions } = c.get('workspace');
    const userId = c.get('user').id;
    if (expectedMemberId !== undefined && expectedMemberId !== memberId) {
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    }
    // Existing reader checks exact member/user/workspace/role in the same read-only SQL statement.
    const preview = customerErasureImpactResponseSchema.parse(
      await readErasureImpact({
        userId,
        workspaceId,
        memberId,
        role,
        permissions,
        customerId: customerId.data.toLowerCase(),
      })
    );
    const member = await findMembership(workspaceId, userId);
    if (member?.memberId !== memberId)
      return jsonError(
        c,
        404,
        API_ERROR_CODES.WORKSPACE_NOT_FOUND,
        AUTH_MESSAGES.WORKSPACE_NOT_FOUND
      );
    if (
      member.role !== role ||
      !permissionsForRole(member.role).includes(ERASURE_IMPACT_PERMISSION)
    ) {
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, CUSTOMER_PRIVACY_MESSAGES.forbidden);
    }
    // Final session recheck on the original request follows the last awaited membership lookup.
    const user = await getSessionUser(c.req.raw.headers);
    if (user?.id !== userId)
      return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
    return c.json(preview, 200);
  }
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
      (c) => readCurrent(c)
    )
    .post(
      `/:customerId/${ERASURE_IMPACT_SEGMENT}/actor-bound`,
      requirePermission(ERASURE_IMPACT_PERMISSION),
      async (c, next) => {
        if (
          c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        ) {
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        }
        return next();
      },
      bodyLimit({
        maxSize: 512,
        onError: (c) =>
          jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
      }),
      requireJsonBody,
      zValidator('json', expectedMemberSchema, (result, c) => {
        if (!result.success)
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            CUSTOMER_PRIVACY_MESSAGES.invalidRequest
          );
        return undefined;
      }),
      (c) => readCurrent(c, c.req.valid('json').expectedMemberId)
    );
}
