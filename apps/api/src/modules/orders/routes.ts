import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  createManualOrderInputSchema,
  listOrdersQuerySchema,
} from '@repo/contracts';
import { Hono } from 'hono';
import { z } from 'zod';

import { requireAuth } from '../../middleware/requireAuth';
import { requireJsonBody } from '../../middleware/requireJsonBody';
import { requirePermission } from '../../middleware/requirePermission';
import { requireWorkspace } from '../../middleware/requireWorkspace';
import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { jsonError, toFieldMessages } from '../../middleware/utils';
import { WORKSPACES_BASE_PATH } from '../workspaces/constants';
import { ORDER_MESSAGES, ORDERS_ROUTE_SEGMENT } from './constants';
import { OrderRequestError } from './errors';
import type { OrderCreator, OrderLister, OrderReader } from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  createOrder: OrderCreator;
  /** Off by default: while retention and erasure for order data are not built, no order is written. */
  createEnabled: boolean;
  listOrders: OrderLister;
  readOrder: OrderReader;
};

const orderIdSchema = z.uuid();

/** Mounts the authenticated order endpoints (create, list, detail) under the workspace path; create answers 503 until the create gate is on, reads need only orders.read. */
export function createOrderRoutes({
  getSessionUser,
  findMembership,
  createOrder,
  createEnabled,
  listOrders,
  readOrder,
}: Dependencies) {
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${ORDERS_ROUTE_SEGMENT}`)
    .onError((error, c) => {
      if (!(error instanceof OrderRequestError)) {
        throw error;
      }
      switch (error.kind) {
        case 'forbidden':
          return jsonError(
            c,
            403,
            API_ERROR_CODES.FORBIDDEN,
            'You cannot do that in this workspace.'
          );
        case 'idempotency_conflict':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            ORDER_MESSAGES.IDEMPOTENCY_CONFLICT
          );
        case 'validation_failed':
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ORDER_MESSAGES.VALIDATION_FAILED,
            error.fields
          );
      }
    })
    .use('*', requireAuth(getSessionUser), requireWorkspace(findMembership))
    .get(
      '/',
      requirePermission('orders.read'),
      zValidator('query', listOrdersQuerySchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ORDER_MESSAGES.INVALID_QUERY,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        const { workspaceId, permissions } = c.get('workspace');
        return c.json(await listOrders({ workspaceId, permissions, query: c.req.valid('query') }));
      }
    )
    .get('/:orderId', requirePermission('orders.read'), async (c) => {
      // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
      const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
      const { workspaceId, permissions } = c.get('workspace');
      const order = orderId.success
        ? await readOrder({ workspaceId, permissions, orderId: orderId.data.toLowerCase() })
        : null;
      if (!order) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
      }
      return c.json({ order });
    })
    .post(
      '/',
      requirePermission('orders.create'),
      async (c, next) => {
        // Refuse before reading the body or touching the database when order writes are gated off.
        if (!createEnabled) {
          return jsonError(
            c,
            503,
            API_ERROR_CODES.SERVICE_UNAVAILABLE,
            ORDER_MESSAGES.CREATE_DISABLED
          );
        }
        await next();
        return undefined;
      },
      requireJsonBody,
      zValidator('json', createManualOrderInputSchema, (result, c) => {
        if (!result.success) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ORDER_MESSAGES.VALIDATION_FAILED,
            toFieldMessages(result.error.issues)
          );
        }
        return undefined;
      }),
      async (c) => {
        const idempotencyKey = c.req.header(IDEMPOTENCY_KEY_HEADER);
        if (idempotencyKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
          return jsonError(
            c,
            422,
            API_ERROR_CODES.VALIDATION_FAILED,
            ORDER_MESSAGES.VALIDATION_FAILED,
            { [IDEMPOTENCY_KEY_HEADER]: ORDER_MESSAGES.IDEMPOTENCY_KEY_REQUIRED }
          );
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await createOrder({
          workspaceId,
          memberId,
          permissions,
          idempotencyKey,
          input: c.req.valid('json'),
        });
        return c.json({ order: result.order }, result.replayed ? 200 : 201);
      }
    );
}
