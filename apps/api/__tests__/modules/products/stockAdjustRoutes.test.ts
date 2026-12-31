import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import type {
  AdjustStockRequest,
  AdjustStockResult,
  StockAdjuster,
} from '../../../src/modules/productManagement/types';
import { createProductRoutes } from '../../../src/modules/products/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';

const WORKSPACE_ID = randomUUID();
const MEMBER_ID = randomUUID();
const USER_ID = randomUUID();
const VARIANT_ID = randomUUID();
const PATH = `/api/workspaces/${WORKSPACE_ID}/products/variants/${VARIANT_ID}/stock-adjustments`;
const BODY = { quantity: 5, reason: 'Recount after stocktake' };
const KEY = 'adjust-key-1';
const RESULT = {
  adjustment: { id: 'movement-1', variantId: VARIANT_ID, quantity: 5, reason: BODY.reason },
  variant: { id: VARIANT_ID, stock: { onHand: 15, reserved: 4, available: 11 } },
};

type Options = {
  signedIn?: boolean;
  member?: boolean;
  role?: WorkspaceRole;
  enabled?: boolean;
  /** Product creation gate; defaults to the stock gate so only the distinct-gate tests separate them. */
  productsEnabled?: boolean;
  adjustStock?: StockAdjuster;
  replayed?: boolean;
};

/** Builds the real catalog router inside the real app with a fake adjuster and a synthetic member. */
function buildApp(options: Options = {}) {
  const { signedIn = true, member = true, role = WorkspaceRole.ADMIN, enabled = true } = options;
  const requests: AdjustStockRequest[] = [];
  const adjustStock: StockAdjuster =
    options.adjustStock ??
    (async (request) => {
      requests.push(request);
      return { ...RESULT, replayed: options.replayed ?? false } as unknown as AdjustStockResult;
    });
  const dependencies = {
    getSessionUser: async () => (signedIn ? { id: USER_ID, name: 'Seller', role: 'user' } : null),
    findMembership: async (workspaceId: string) =>
      member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
  };
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    orderRoutes: createOrderRoutes({
      ...dependencies,
      createOrder: jest.fn(),
      confirmOrder: jest.fn(),
      cancelOrder: jest.fn(),
      ...UNUSED_FULFILMENT_STEPS,
      createEnabled: true,
      manualCreateEnabled: true,
      listOrders: async () => ({ items: [], nextCursor: null }),
      readOrder: async () => null,
    }),
    productRoutes: createProductRoutes({
      db: createFakeDatabase([]).db,
      ...dependencies,
      createProduct: jest.fn(),
      adjustStock,
      createEnabled: options.productsEnabled ?? enabled,
      stockAdjustEnabled: enabled,
    }),
  });
  return { app, requests };
}

/** Sends an adjustment (a string body is sent verbatim) with the given headers. */
function post(
  app: ReturnType<typeof buildApp>['app'],
  body: unknown,
  headers: Record<string, string> = { 'Idempotency-Key': KEY }
) {
  return app.request(PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('POST /api/workspaces/:workspaceId/products/variants/:variantId/stock-adjustments', () => {
  it('answers 401 without a session and 404 for a non-member, gate on or off', async () => {
    for (const enabled of [true, false]) {
      expect((await post(buildApp({ signedIn: false, enabled }).app, BODY)).status).toBe(401);
      expect((await post(buildApp({ member: false, enabled }).app, BODY)).status).toBe(404);
    }
  });

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'answers 403 to a %s before the gate and before reading the body',
    async (role) => {
      for (const enabled of [true, false]) {
        const { app, requests } = buildApp({ role, enabled });
        const response = await post(app, 'not json', {});
        expect(response.status).toBe(403);
        expect(requests).toHaveLength(0);
      }
    }
  );

  it('answers 503 to an owner or admin while the gate is off, before the key or body is read', async () => {
    for (const role of [WorkspaceRole.OWNER, WorkspaceRole.ADMIN]) {
      const { app, requests } = buildApp({ role, enabled: false });
      const response = await post(app, 'not json', {});
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect(requests).toHaveLength(0);
    }
  });

  it('keeps stock adjustment off with 503 and no mutation when only the product-creation gate is on', async () => {
    for (const role of [WorkspaceRole.OWNER, WorkspaceRole.ADMIN]) {
      const { app, requests } = buildApp({ role, enabled: false, productsEnabled: true });
      const response = await post(app, BODY);
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect(requests).toHaveLength(0);
    }
  });

  it('adjusts when only the stock gate is on, independent of product creation', async () => {
    const { app, requests } = buildApp({ enabled: true, productsEnabled: false });
    expect((await post(app, BODY)).status).toBe(201);
    expect(requests).toHaveLength(1);
  });

  it('refuses a missing or malformed key with 422 before reading the body', async () => {
    const { app, requests } = buildApp();
    const attempts: Record<string, string>[] = [
      {},
      { 'Idempotency-Key': 'has space' },
      { 'Idempotency-Key': 'k'.repeat(129) },
    ];
    for (const headers of attempts) {
      const response = await post(app, 'not json', headers);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields).toHaveProperty('Idempotency-Key');
    }
    expect(requests).toHaveLength(0);
  });

  it('refuses a non-JSON body with 400 and an invalid body with 422', async () => {
    const { app, requests } = buildApp();
    expect((await post(app, 'not json')).status).toBe(400);
    const invalid = await post(app, { quantity: 0, reason: ' ', workspaceId: WORKSPACE_ID });
    expect(invalid.status).toBe(422);
    expect(requests).toHaveLength(0);
  });

  it('passes the verified actor, the path variant and the validated body, and answers 201 then 200', async () => {
    const created = buildApp();
    const response = await post(created.app, { ...BODY, reason: `  ${BODY.reason}  ` });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(RESULT);
    expect(created.requests).toEqual([
      {
        actor: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, userId: USER_ID },
        variantId: VARIANT_ID,
        idempotencyKey: KEY,
        input: BODY,
      },
    ]);
    expect((await post(buildApp({ replayed: true }).app, BODY)).status).toBe(200);
  });

  describe('error translation', () => {
    /** Builds an app whose adjuster rejects with the given error. */
    function failing(error: Error) {
      return buildApp({
        adjustStock: async () => {
          throw error;
        },
      }).app;
    }

    it.each([
      ['forbidden', undefined, 403, 'forbidden'],
      ['idempotency_conflict', undefined, 409, 'idempotency_conflict'],
      ['not_found', { variantId: 'x' }, 404, 'not_found'],
      ['stock_conflict', { quantity: 'x' }, 409, 'stock_conflict'],
      ['validation_failed', { quantity: 'x' }, 422, 'validation_failed'],
    ] as const)('maps %s to %i with its fields', async (kind, fields, status, code) => {
      const response = await post(failing(new ProductRequestError(kind, fields)), BODY);
      expect(response.status).toBe(status);
      const body = await response.json();
      expect(body.error.code).toBe(code);
      if (fields) expect(body.error.fields).toEqual(fields);
    });

    it('answers an unexpected error with a generic 500', async () => {
      const response = await post(failing(new Error('secret detail')), BODY);
      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain('secret detail');
    });
  });
});
