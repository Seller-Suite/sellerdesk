import { zValidator } from '@hono/zod-validator';
import {
  API_ERROR_CODES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  ORDER_CONTRACT_VERSIONS,
  createManualOrderInputSchema,
  DEFAULT_FULFILMENT_METHOD,
  isLegacyRepresentable,
  resolveFulfilmentMethod,
  listOrdersQuerySchema,
  resolveOrderContractVersion,
  toLegacyOrderDetail,
  toLegacyPublicOrder,
  searchOrdersBodySchema,
  orderVersionPreconditionSchema,
  permissionsForRole,
  restockReturnInputSchema,
  type FulfilmentMethod,
  type OrderDetail,
  type PublicOrder,
} from '@repo/contracts';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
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
import { OrderReadAccessError, OrderRequestError } from './errors';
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
  /** Independent and off by default: POST create stays closed until this is on as well, so enabling lifecycle writes never opens manual creation. */
  manualCreateEnabled: boolean;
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
  return {
    userId: c.get('user').id,
    workspaceId,
    memberId,
    permissions,
    orderId: orderId.data.toLowerCase(),
  };
}

/** Reports whether the caller asked, in `Accept`, for the contract that carries the fulfilment method and a null address. */
function wantsFulfilmentContract(c: Context<WorkspaceContext>): boolean {
  return (
    resolveOrderContractVersion(c.req.header('Accept')) ===
    ORDER_CONTRACT_VERSIONS.FULFILMENT_METHOD
  );
}

/** True when a create request names the courier method, explicitly or by leaving it out. */
function isLegacyMethod(input: { fulfilmentMethod?: FulfilmentMethod | undefined }): boolean {
  return resolveFulfilmentMethod(input) === DEFAULT_FULFILMENT_METHOD;
}

/** Refuses a caller whose contract cannot represent the order, with no order data, so an address is never made up and nothing is omitted silently. */
function refuseUnsupportedClient(c: Context<WorkspaceContext>) {
  return jsonError(
    c,
    426,
    API_ERROR_CODES.CLIENT_UPGRADE_REQUIRED,
    ORDER_MESSAGES.CLIENT_UPGRADE_REQUIRED
  );
}

/** Answers with an order in the contract the caller asked for; a caller on the legacy contract gets the exact original shape, or a refusal for an order it cannot represent. */
function respondWithOrder<Extra extends object = Record<never, never>>(
  c: Context<WorkspaceContext>,
  order: PublicOrder,
  status: 200 | 201 = 200,
  extra?: Extra
) {
  if (wantsFulfilmentContract(c)) {
    return c.json({ order, ...extra }, status);
  }
  const legacyOrder = toLegacyPublicOrder(order);
  return legacyOrder
    ? c.json({ order: legacyOrder, ...extra }, status)
    : refuseUnsupportedClient(c);
}

/** Answers with an order detail in the contract the caller asked for, or a refusal when the legacy contract cannot represent it. */
function respondWithOrderDetail(c: Context<WorkspaceContext>, order: OrderDetail) {
  if (wantsFulfilmentContract(c)) {
    return c.json({ order }, 200);
  }
  const legacyOrder = toLegacyOrderDetail(order);
  return legacyOrder ? c.json({ order: legacyOrder }, 200) : refuseUnsupportedClient(c);
}

/** Mounts the authenticated order endpoints (create, list, detail, confirm, cancel, process, pack, unpack, ship, deliver, return-to-origin, return request, approve, reject, receive, close, restock) under the workspace path; every write answers 503 until the write gate is on, reads need only orders.read. */
export function createOrderRoutes({
  getSessionUser,
  findMembership,
  createOrder,
  createEnabled,
  manualCreateEnabled,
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
  /** Refuses with 503 before reading a body or reaching the creator unless both the manual-create gate and the shared order-write gate are on. */
  const requireManualCreateEnabled = createMiddleware<WorkspaceContext>(async (c, next) => {
    if (!manualCreateEnabled || !createEnabled) {
      return jsonError(
        c,
        503,
        API_ERROR_CODES.SERVICE_UNAVAILABLE,
        ORDER_MESSAGES.MANUAL_CREATE_DISABLED
      );
    }
    await next();
    return undefined;
  });
  /** Refuses a slow read if the validated session or exact workspace grant changed before its response. */
  async function revalidateReadActor(c: Context<WorkspaceContext>) {
    const { workspaceId, memberId, permissions } = c.get('workspace');
    const userId = c.get('user').id;
    const user = await getSessionUser(c.req.raw.headers);
    if (user?.id !== userId) throw new OrderReadAccessError('unauthorized');
    const membership = await findMembership(workspaceId, userId);
    if (membership?.memberId !== memberId) throw new OrderReadAccessError('workspace_not_found');
    const grants = permissionsForRole(membership.role);
    if (
      !grants.includes('orders.read') ||
      [...grants].sort().join(',') !== [...permissions].sort().join(',')
    ) {
      throw new OrderReadAccessError('forbidden');
    }
    const finalUser = await getSessionUser(c.req.raw.headers);
    if (finalUser?.id !== userId) throw new OrderReadAccessError('unauthorized');
  }

  /** Refuses a legacy-contract caller before any write to an order it cannot represent, so no change is made behind a response it could not read. */
  const requireLegacyOrderSupport = createMiddleware<WorkspaceContext>(async (c, next) => {
    const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
    if (!wantsFulfilmentContract(c) && orderId.success) {
      const { workspaceId, memberId, permissions } = c.get('workspace');
      try {
        const order = await readOrder({
          workspaceId,
          permissions,
          actor: { userId: c.get('user').id, memberId },
          orderId: orderId.data.toLowerCase(),
        });
        await revalidateReadActor(c);
        if (order && !isLegacyRepresentable(order)) {
          return refuseUnsupportedClient(c);
        }
      } catch (error) {
        // This write preflight runs only after the workspace middleware admitted the actor.
        // Retirement now is the existing mutation forbidden response, not a new workspace lookup.
        // A null order is not this error; normal missing-order and initial cross-tenant 404s stay unchanged.
        if (error instanceof OrderReadAccessError && error.kind === 'workspace_not_found') {
          throw new OrderRequestError('forbidden');
        }
        throw error;
      }
    }
    await next();
    return undefined;
  });
  return new Hono<WorkspaceContext>()
    .basePath(`${WORKSPACES_BASE_PATH}/:workspaceId/${ORDERS_ROUTE_SEGMENT}`)
    .onError((error, c) => {
      // A read whose actor no longer holds in its own snapshot answers like the workspace middleware does.
      if (error instanceof OrderReadAccessError) {
        if (error.kind === 'unauthorized') {
          return jsonError(c, 401, API_ERROR_CODES.UNAUTHORIZED, AUTH_MESSAGES.UNAUTHORIZED);
        }
        return error.kind === 'forbidden'
          ? jsonError(c, 403, API_ERROR_CODES.FORBIDDEN, 'You cannot do that in this workspace.')
          : jsonError(
              c,
              404,
              API_ERROR_CODES.WORKSPACE_NOT_FOUND,
              AUTH_MESSAGES.WORKSPACE_NOT_FOUND
            );
      }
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
    .use('*', async (c, next) => {
      // The body depends on the Accept contract, so caches must key on it.
      c.header('Vary', 'Accept');
      await next();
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
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await listOrders({
          workspaceId,
          permissions,
          actor: { userId: c.get('user').id, memberId },
          query: c.req.valid('query'),
        });
        await revalidateReadActor(c);
        return c.json(result);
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
        const result = await listOrders({
          workspaceId,
          permissions,
          actor: { userId: c.get('user').id, memberId },
          query,
          search: { text: search, memberId, userId: c.get('user').id },
        });
        await revalidateReadActor(c);
        return c.json(result);
      }
    )
    .get('/:orderId', requirePermission('orders.read'), async (c) => {
      // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
      const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
      const { workspaceId, memberId, permissions } = c.get('workspace');
      const order = orderId.success
        ? await readOrder({
            workspaceId,
            permissions,
            actor: { userId: c.get('user').id, memberId },
            orderId: orderId.data.toLowerCase(),
          })
        : null;
      if (orderId.success) await revalidateReadActor(c);
      if (!order) {
        return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
      }
      return respondWithOrderDetail(c, order);
    })
    .post(
      '/',
      requirePermission('orders.create'),
      requireManualCreateEnabled,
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
        const input = c.req.valid('json');
        // A legacy-contract caller cannot read a non-courier order back, so it is refused before anything is written.
        if (!wantsFulfilmentContract(c) && !isLegacyMethod(input)) {
          return refuseUnsupportedClient(c);
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await createOrder({
          userId: c.get('user').id,
          workspaceId,
          memberId,
          permissions,
          idempotencyKey,
          input,
        });
        return respondWithOrder(c, result.order, result.replayed ? 200 : 201);
      }
    )
    .post(
      '/:orderId/confirm',
      requirePermission(ORDER_CONFIRM_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
        const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
        if (!orderId.success) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await confirmOrder({
          userId: c.get('user').id,
          workspaceId,
          memberId,
          permissions,
          orderId: orderId.data.toLowerCase(),
        });
        return respondWithOrder(c, result.order);
      }
    )
    .post(
      '/:orderId/process',
      requirePermission(ORDER_PROCESS_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await processOrder(request)).order);
      }
    )
    .post(
      '/:orderId/pack',
      requirePermission(ORDER_PACK_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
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
        return respondWithOrder(c, (await packOrder({ ...request, expectedVersion })).order);
      }
    )
    .post(
      '/:orderId/unpack',
      requirePermission(ORDER_UNPACK_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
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
        return respondWithOrder(c, (await unpackOrder({ ...request, expectedVersion })).order);
      }
    )
    .post(
      '/:orderId/return-to-origin',
      requirePermission(ORDER_RETURN_TO_ORIGIN_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await returnOrderToOrigin(request)).order);
      }
    )
    .post(
      '/:orderId/return/request',
      requirePermission(ORDER_RETURN_REQUEST_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await requestReturn(request)).order);
      }
    )
    .post(
      '/:orderId/return/approve',
      requirePermission(ORDER_RETURN_APPROVE_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await approveReturn(request)).order);
      }
    )
    .post(
      '/:orderId/return/reject',
      requirePermission(ORDER_RETURN_REJECT_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await rejectReturn(request)).order);
      }
    )
    .post(
      '/:orderId/return/receive',
      requirePermission(ORDER_RETURN_RECEIVE_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await receiveReturn(request)).order);
      }
    )
    .post(
      '/:orderId/return/close',
      requirePermission(ORDER_RETURN_CLOSE_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await closeReturn(request)).order);
      }
    )
    .post(
      '/:orderId/return/restock',
      requirePermission(ORDER_RETURN_RESTOCK_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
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
        return respondWithOrder(c, order, 200, { restocked });
      }
    )
    .post(
      '/:orderId/ship',
      requirePermission(ORDER_SHIP_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await shipOrder(request)).order);
      }
    )
    .post(
      '/:orderId/deliver',
      requirePermission(ORDER_DELIVER_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        const request = readFulfilmentRequest(c);
        if (!request) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        return respondWithOrder(c, (await deliverOrder(request)).order);
      }
    )
    .post(
      '/:orderId/cancel',
      requirePermission(ORDER_CANCEL_PERMISSION),
      requireWritesEnabled,
      requireLegacyOrderSupport,
      async (c) => {
        // A malformed id is the same 404 as a missing or cross-workspace one, so ids reveal nothing.
        const orderId = orderIdSchema.safeParse(c.req.param('orderId'));
        if (!orderId.success) {
          return jsonError(c, 404, API_ERROR_CODES.NOT_FOUND, ORDER_MESSAGES.ORDER_NOT_FOUND);
        }
        const { workspaceId, memberId, permissions } = c.get('workspace');
        const result = await cancelOrder({
          userId: c.get('user').id,
          workspaceId,
          memberId,
          permissions,
          orderId: orderId.data.toLowerCase(),
        });
        return respondWithOrder(c, result.order);
      }
    );
}
