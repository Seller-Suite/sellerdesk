import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  actorBoundInvoiceDraftRequestSchema,
  actorBoundInvoiceDraftResponseSchema,
  permissionsForRole,
  isWorkspaceRole,
  type InvoiceDraftOrder,
  type OrderDetail,
} from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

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
import { OrderReadAccessError } from './errors';
import type { OrderReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  /** Compose only with the existing actor-verified getOrder RR reader. */
  readOrder: OrderReader;
};

/** Allowlist existing draft amounts explicitly; never forward full order detail or arbitrary fields. */
function toDraft(order: OrderDetail): InvoiceDraftOrder {
  const { id, version, orderNumber, currency, status, paymentStatus, totals, payment } = order;
  return {
    id,
    version,
    orderNumber,
    currency,
    status,
    paymentStatus,
    totals,
    payment,
    items: order.items.map(
      ({
        lineId,
        productName,
        variantLabel,
        quantity,
        unitPriceMinor,
        taxBasisPoints,
        discountMinor,
        grossMinor,
        netMinor,
        taxMinor,
        totalMinor,
      }) => ({
        lineId,
        productName,
        variantLabel,
        quantity,
        unitPriceMinor,
        taxBasisPoints,
        discountMinor,
        grossMinor,
        netMinor,
        taxMinor,
        totalMinor,
      })
    ),
  };
}

/** Staged read-only route, not mounted by createApp. No invoice issuance or payment operation. */
export function createActorBoundInvoiceDraftRoutes({
  getSessionUser,
  findMembership,
  readOrder,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/orders`)
    .onError((error, c) => {
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL);
      if (!(error instanceof OrderReadAccessError)) {
        if (error instanceof HTTPException) {
          return c.json(
            { error: { code: ERROR_CODES.HTTP_ERROR, message: 'Request failed' } },
            error.status
          );
        }
        return c.json(
          { error: { code: ERROR_CODES.INTERNAL_ERROR, message: 'Something went wrong' } },
          500
        );
      }
      if (error.kind === 'unauthorized')
        return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
      if (error.kind === 'workspace_not_found')
        return jsonError(
          c,
          404,
          API_ERROR_CODES.WORKSPACE_NOT_FOUND,
          AUTH_MESSAGES.WORKSPACE_NOT_FOUND
        );
      return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
    })
    .post(
      '/:orderId/invoice-draft',
      requireAuth(getSessionUser),
      requireWorkspace(findMembership),
      requirePermission('orders.read'),
      async (c, next) => {
        if (
          c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        )
          return jsonError(
            c,
            400,
            API_ERROR_CODES.MALFORMED_REQUEST,
            AUTH_MESSAGES.MALFORMED_REQUEST
          );
        return next();
      },
      bodyLimit({
        maxSize: 512,
        onError: (c) =>
          jsonError(c, 413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, 'The request is too large.'),
      }),
      requireJsonBody,
      zValidator('json', actorBoundInvoiceDraftRequestSchema, (result, c) => {
        if (!result.success)
          return jsonError(c, 400, API_ERROR_CODES.VALIDATION_FAILED, 'Invalid request.');
        return undefined;
      }),
      async (c) => {
        const { workspaceId, memberId } = c.get('workspace');
        const userId = c.get('user').id;
        const parsed = z.uuid().safeParse(c.req.param('orderId'));
        if (!parsed.success || c.req.valid('json').expectedMemberId !== memberId)
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        const orderId = parsed.data;
        // The existing reader verifies this exact actor as its first RR statement. Do not
        // pass inbox permissions, and never use expectedMemberId as the source of authority.
        const order = await readOrder({
          workspaceId,
          orderId,
          actor: { memberId, userId },
          permissions: ['orders.read'],
        });
        if (order && order.id !== orderId) throw new OrderReadAccessError('workspace_not_found');
        const response =
          order &&
          actorBoundInvoiceDraftResponseSchema.parse({
            memberId,
            workspaceId,
            order: toDraft(order),
          });
        const fresh = await findMembership(workspaceId, userId);
        if (fresh?.memberId !== memberId)
          return jsonError(
            c,
            404,
            API_ERROR_CODES.WORKSPACE_NOT_FOUND,
            AUTH_MESSAGES.WORKSPACE_NOT_FOUND
          );
        if (!isWorkspaceRole(fresh.role) || !permissionsForRole(fresh.role).includes('orders.read'))
          return jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, AUTH_MESSAGES.FORBIDDEN);
        // Resolve the original request headers after the last awaited membership lookup.
        // SessionUserReader attests the current user, not a server session identifier.
        const freshUser = await getSessionUser(c.req.raw.headers);
        if (freshUser?.id !== userId)
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        if (!response) return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, 'Order not found.');
        return c.json(response);
      }
    );
}

export type ActorBoundInvoiceDraftAppType = ReturnType<typeof createActorBoundInvoiceDraftRoutes>;
