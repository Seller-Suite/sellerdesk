import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  createManualOrderInputSchema,
  listOrdersQuerySchema,
  searchOrdersBodySchema,
  orderVersionPreconditionSchema,
  restockReturnInputSchema,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { bodyLimit } from 'hono/body-limit';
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
import {
  ORDER_CANCEL_PERMISSION,
  ORDER_CONFIRM_PERMISSION,
  ORDER_DELIVER_PERMISSION,
  ORDER_MESSAGES,
  ORDER_PACK_PERMISSION,
  ORDER_PROCESS_PERMISSION,
  ORDER_RETURN_APPROVE_PERMISSION,
  ORDER_RETURN_CLOSE_PERMISSION,
  ORDER_RETURN_RECEIVE_PERMISSION,
  ORDER_RETURN_RESTOCK_PERMISSION,
  ORDER_RETURN_REJECT_PERMISSION,
  ORDER_RETURN_REQUEST_PERMISSION,
  ORDER_RETURN_TO_ORIGIN_PERMISSION,
  ORDER_SHIP_PERMISSION,
  ORDER_UNPACK_PERMISSION,
  ORDERS_ROUTE_SEGMENT,
} from './constants';
import { OrderRequestError } from './errors';
import type {
  OrderCanceller,
  OrderConfirmer,
  OrderCreator,
  OrderDeliverer,
  OrderLister,
  OrderPacker,
  OrderProcessor,
  OrderReader,
  OrderReturnApprover,
  OrderReturnCloser,
  OrderReturnReceiver,
  OrderReturnRestocker,
  OrderReturnedToOriginMarker,
  OrderReturnRejecter,
  OrderReturnRequester,
  OrderShipper,
  OrderUnpacker,
} from './types';

type Dependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  createOrder: OrderCreator;
  /** Off by default: while retention and erasure for order data are not built, no order is created or confirmed. */
  createEnabled: boolean;
  listOrders: OrderLister;
  readOrder: OrderReader;
  confirmOrder: OrderConfirmer;
  cancelOrder: OrderCanceller;
  processOrder: OrderProcessor;
  packOrder: OrderPacker;
  shipOrder: OrderShipper;
  deliverOrder: OrderDeliverer;
  unpackOrder: OrderUnpacker;
  returnOrderToOrigin: OrderReturnedToOriginMarker;
  requestReturn: OrderReturnRequester;
  approveReturn: OrderReturnApprover;
  rejectReturn: OrderReturnRejecter;
  receiveReturn: OrderReturnReceiver;
  closeReturn: OrderReturnCloser;
  restockReturn: OrderReturnRestocker;
};

const orderIdSchema = z.uuid();

/** Builds the workspace-scoped request a fulfilment step takes, or null when the order id is malformed (answered as the same 404 as a missing order, so ids reveal nothing). */
function readFulfilmentRequest(c: Context<WorkspaceContext>) {
  const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
  if (!orderId.success) {
    return null;
  }
  const { workspaceId, memberId, permissions } = c.get('workspace');
  return { workspaceId, memberId, permissions, orderId: orderId.data.toLowerCase() };
}

/** Mounts the authenticated order endpoints (create, list, detail, confirm, cancel, process, pack, unpack, ship, deliver, return-to-origin, return request, approve, reject, receive, close, restock) under the workspace path; every write answers 503 until the write gate is on, reads need only orders.read. */
export function createOrderRoutes({
  getSessionUser,
  findMembership,
  createOrder,
  createEnabled,
  listOrders,
  readOrder,
  confirmOrder,
  cancelOrder,
  processOrder,
  packOrder,
  shipOrder,
  deliverOrder,
  unpackOrder,
  returnOrderToOrigin,
  requestReturn,
  approveReturn,
  rejectReturn,
  receiveReturn,
  closeReturn,
  restockReturn,
}: Dependencies) {
  /** Refuses with 503 before reading a body or touching the database while the global order-write gate is off. */
  const requireWritesEnabled = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (!createEnabled) {
      return jsonError(c, 503, API_ERROR_CODES.SERVICE_UNAVAILABLE, ORDER_MESSAGES.WRITES_DISABLED);
    }
    await next();
    return undefined;
  });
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
        case 'not_found':
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        case 'idempotency_conflict':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            ORDER_MESSAGES.IDEMPOTENCY_CONFLICT
          );
        case 'version_conflict':
          return jsonError(
            c,
            409,
            API_ERROR_CODES.ORDER_VERSION_CONFLICT,
            ORDER_MESSAGES.VERSION_CONFLICT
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
    .post(
      '/search',
      requirePermission('orders.read'),
      async (c, next) => {
        c.header('Cache-Control', 'private, no-store');
        if ([...new URL(c.req.url).searchParams].length) {
          return jsonError(c, 422, API_ERROR_CODES.VALIDATION_FAILED, ORDER_MESSAGES.INVALID_QUERY);
        }
        await next();
        return undefined;
      },
      bodyLimit({ maxSize: 4096 }),
      requireJsonBody,
      zValidator('json', searchOrdersBodySchema, (result, c) => {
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
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const { search, ...query } = c.req.valid('json');
        return c.json(
          await listOrders({
            workspaceId,
            permissions,
            query,
            search: { text: search, memberId, userId: c.get('user').id },
          })
        );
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
      requireWritesEnabled,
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
    )
    .post(
      '/:orderId/confirm',
      requirePermission(ORDER_CONFIRM_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
        const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
        if (!orderId.success) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await confirmOrder({
          workspaceId,
          memberId,
          permissions,
          orderId: orderId.data.toLowerCase(),
        });
        return c.json({ order: result.order }, 200);
      }
    )
    .post(
      '/:orderId/process',
      requirePermission(ORDER_PROCESS_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await processOrder(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/pack',
      requirePermission(ORDER_PACK_PERMISSION),
      requireWritesEnabled,
      requireJsonBody,
      zValidator('json', orderVersionPreconditionSchema, (result, c) => {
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
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { expectedVersion } = c.req.valid('json');
        return c.json({ order: (await packOrder({ ...request, expectedVersion })).order }, 200);
      }
    )
    .post(
      '/:orderId/unpack',
      requirePermission(ORDER_UNPACK_PERMISSION),
      requireWritesEnabled,
      requireJsonBody,
      zValidator('json', orderVersionPreconditionSchema, (result, c) => {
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
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { expectedVersion } = c.req.valid('json');
        return c.json({ order: (await unpackOrder({ ...request, expectedVersion })).order }, 200);
      }
    )
    .post(
      '/:orderId/return-to-origin',
      requirePermission(ORDER_RETURN_TO_ORIGIN_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await returnOrderToOrigin(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/request',
      requirePermission(ORDER_RETURN_REQUEST_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await requestReturn(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/approve',
      requirePermission(ORDER_RETURN_APPROVE_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await approveReturn(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/reject',
      requirePermission(ORDER_RETURN_REJECT_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await rejectReturn(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/receive',
      requirePermission(ORDER_RETURN_RECEIVE_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await receiveReturn(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/close',
      requirePermission(ORDER_RETURN_CLOSE_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await closeReturn(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/return/restock',
      requirePermission(ORDER_RETURN_RESTOCK_PERMISSION),
      requireWritesEnabled,
      requireJsonBody,
      zValidator('json', restockReturnInputSchema, (result, c) => {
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
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { lines } = c.req.valid('json');
        const { order, restocked } = await restockReturn({ ...request, lines });
        return c.json({ order, restocked }, 200);
      }
    )
    .post(
      '/:orderId/ship',
      requirePermission(ORDER_SHIP_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await shipOrder(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/deliver',
      requirePermission(ORDER_DELIVER_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return c.json({ order: (await deliverOrder(request)).order }, 200);
      }
    )
    .post(
      '/:orderId/cancel',
      requirePermission(ORDER_CANCEL_PERMISSION),
      requireWritesEnabled,
      async (c) => {
        // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
        const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
        if (!orderId.success) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await cancelOrder({
          workspaceId,
          memberId,
          permissions,
          orderId: orderId.data.toLowerCase(),
        });
        return c.json({ order: result.order }, 200);
      }
    );
}
