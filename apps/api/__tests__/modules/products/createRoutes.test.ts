import { randomUUID } from 'node:crypto';

import { createProductInputSchema, WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createApiClient } from '../../../../../packages/api-client/src/client';
import { createProduct as createProductClient } from '../../../../../packages/api-client/src/createProduct';
import { createApp } from '../../../src/app';
import { createOrderRoutes } from '../../../src/modules/orders/routes';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import { toPublicProduct } from '../../../src/modules/productManagement/utils';
import type {
  CreateProductRequest,
  ProductCreator,
} from '../../../src/modules/productManagement/types';
import { createProductRoutes } from '../../../src/modules/products/routes';
import { createFakeDatabase } from '../../utils/fakeDatabase';
import { UNUSED_FULFILMENT_STEPS } from '../../utils/fulfilmentRouteStubs';

const WORKSPACE_ID = randomUUID();
const MEMBER_ID = randomUUID();
const USER_ID = randomUUID();
const OTHER_WORKSPACE_ID = randomUUID();
const PATH = '/api/workspaces/' + WORKSPACE_ID + '/products';
const BODY = {
  name: 'Cotton kurta',
  variants: [{ sku: 'KUR-1', salePriceMinor: 129900, purchasePriceMinor: 70000 }],
};
const KEY = 'create-key-1';
const CREATED = { product: { id: 'product-1', name: 'Cotton kurta', variants: [] } };

type Options = {
  signedIn?: boolean;
  member?: boolean;
  role?: WorkspaceRole;
  createEnabled?: boolean;
  createProduct?: ProductCreator;
  results?: unknown[];
  replayed?: boolean;
};

/** Builds the real catalog router inside the real app with a fake creator and a synthetic member. */
function buildApp(options: Options = {}) {
  const {
    signedIn = true,
    member = true,
    role = WorkspaceRole.ADMIN,
    createEnabled = true,
    results = [],
  } = options;
  const requests: CreateProductRequest[] = [];
  const createProduct: ProductCreator =
    options.createProduct ??
    (async (request) => {
      requests.push(request);
      return { ...CREATED, replayed: options.replayed ?? false } as never;
    });
  const dependencies = {
    getSessionUser: async () => (signedIn ? { id: USER_ID, name: 'Seller', role: 'user' } : null),
    findMembership: async (workspaceId: string) =>
      member && workspaceId === WORKSPACE_ID ? { memberId: MEMBER_ID, role } : null,
  };
  const orderCreate = jest.fn();
  const orderConfirm = jest.fn();
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    orderRoutes: createOrderRoutes({
      ...UNUSED_FULFILMENT_STEPS,
      ...dependencies,
      createOrder: orderCreate,
      confirmOrder: orderConfirm,
      cancelOrder: jest.fn(),
      createEnabled: false,
      manualCreateEnabled: false,
      listOrders: async () => ({ items: [], nextCursor: null }),
      readOrder: async () => null,
    }),
    productRoutes: createProductRoutes({
      db: createFakeDatabase(results).db,
      ...dependencies,
      createProduct,
      adjustStock: jest.fn(),
      createEnabled,
      stockAdjustEnabled: createEnabled,
    }),
  });
  return { app, requests, orderCreate, orderConfirm };
}

/** Sends a create-product request with the given body (a string is sent verbatim). */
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

describe('typed client against the composed product route', () => {
  const now = new Date('2026-12-30T10:00:00.000Z');
  const id = randomUUID();
  const product = toPublicProduct(
    {
      id,
      workspaceId: WORKSPACE_ID,
      name: 'Cotton kurta',
      description: null,
      category: null,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
    [
      {
        id: randomUUID(),
        productId: id,
        workspaceId: WORKSPACE_ID,
        sku: 'KUR-1',
        label: null,
        salePriceMinor: 129900,
        purchasePriceMinor: 70000,
        taxBasisPoints: 0,
        status: 'active',
        onHand: 0,
        reserved: 0,
        version: 1,
        createdAt: now,
        updatedAt: now,
      },
    ],
    'INR'
  );
  const input = { name: '  Cotton kurta  ', variants: BODY.variants };

  function clientFor(app: ReturnType<typeof buildApp>['app']) {
    const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
      app.request(url instanceof Request ? url : String(url), init)
    );
    return { client: createApiClient('http://api.test', { fetch: fetchMock }), fetchMock };
  }

  it('uses the real gate, auth, validation, projection and 201/200 statuses with the injected service outcomes', async () => {
    const creator = jest
      .fn<ReturnType<ProductCreator>, Parameters<ProductCreator>>()
      .mockResolvedValueOnce({ product, replayed: false })
      .mockResolvedValueOnce({ product, replayed: true });
    const { app } = buildApp({ createProduct: creator });
    const { client, fetchMock } = clientFor(app);
    const signal = new AbortController().signal;
    await expect(
      createProductClient(client, WORKSPACE_ID, input, { idempotencyKey: KEY, signal })
    ).resolves.toEqual({ product, replayed: false });
    await expect(
      createProductClient(client, WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).resolves.toEqual({ product, replayed: true });
    expect(creator).toHaveBeenCalledTimes(2);
    expect(creator.mock.calls).toEqual(
      Array.from({ length: 2 }, () => [
        {
          actor: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, userId: USER_ID },
          idempotencyKey: KEY,
          input: createProductInputSchema.parse(input),
        },
      ])
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ signal, cache: 'no-store' });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual(input);
  });

  it('preserves the real gate denial and field-level 409 without retry', async () => {
    const gatedCreator = jest.fn<ReturnType<ProductCreator>, Parameters<ProductCreator>>();
    const gated = clientFor(buildApp({ createProduct: gatedCreator, createEnabled: false }).app);
    await expect(
      createProductClient(gated.client, WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).rejects.toMatchObject({ status: 503, code: 'service_unavailable' });
    expect(gated.fetchMock).toHaveBeenCalledTimes(1);
    expect(gatedCreator).not.toHaveBeenCalled();
    const conflictCreator = jest
      .fn<ReturnType<ProductCreator>, Parameters<ProductCreator>>()
      .mockRejectedValue(new ProductRequestError('sku_conflict', { 'variants.0.sku': 'Taken' }));
    const conflict = clientFor(buildApp({ createProduct: conflictCreator }).app);
    await expect(
      createProductClient(conflict.client, WORKSPACE_ID, input, { idempotencyKey: KEY })
    ).rejects.toMatchObject({
      status: 409,
      code: 'sku_conflict',
      fields: { 'variants.0.sku': 'Taken' },
    });
    expect(conflict.fetchMock).toHaveBeenCalledTimes(1);
    expect(conflictCreator).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/workspaces/:workspaceId/products', () => {
  describe('access', () => {
    it('answers 401 without a session and 404 for a workspace the caller is not in, with the gate on or off', async () => {
      for (const createEnabled of [true, false]) {
        const anonymous = buildApp({ signedIn: false, createEnabled });
        expect((await post(anonymous.app, BODY)).status).toBe(401);
        const outsider = buildApp({ member: false, createEnabled });
        expect((await post(outsider.app, BODY)).status).toBe(404);
        expect(anonymous.requests).toHaveLength(0);
        expect(outsider.requests).toHaveLength(0);
      }
    });

    it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
      'answers 403 to a %s before the gate and before reading the body',
      async (role) => {
        for (const createEnabled of [true, false]) {
          const { app, requests } = buildApp({ role, createEnabled });
          const response = await post(app, 'not json', {});
          expect(response.status).toBe(403);
          expect((await response.json()).error.code).toBe('forbidden');
          expect(requests).toHaveLength(0);
        }
      }
    );

    it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
      'lets a %s past the permission check',
      async (role) => {
        const { app, requests } = buildApp({ role });
        expect((await post(app, BODY)).status).toBe(201);
        expect(requests).toHaveLength(1);
      }
    );
  });

  describe('write gate', () => {
    it('answers 503 to an owner or admin while the gate is off, before the body and the service', async () => {
      for (const role of [WorkspaceRole.OWNER, WorkspaceRole.ADMIN]) {
        const { app, requests } = buildApp({ role, createEnabled: false });
        for (const body of [BODY, 'not json', {}]) {
          const headerSets: Record<string, string>[] = [
            { 'Idempotency-Key': KEY },
            {},
            { 'Idempotency-Key': 'bad key' },
          ];
          for (const headers of headerSets) {
            const response = await post(app, body, headers);
            expect(response.status).toBe(503);
            expect((await response.json()).error.code).toBe('service_unavailable');
          }
          const response = await post(app, body);
          expect(response.status).toBe(503);
          expect(await response.json()).toEqual({
            error: {
              code: 'service_unavailable',
              message: 'Product creation is not available yet.',
            },
          });
        }
        expect(requests).toHaveLength(0);
      }
    });
  });

  describe('idempotency key', () => {
    it.each([
      ['missing', {}],
      ['empty', { 'Idempotency-Key': '' }],
      ['containing a space', { 'Idempotency-Key': 'two words' }],
      ['over 128 characters', { 'Idempotency-Key': 'k'.repeat(129) }],
    ])(
      'answers 422 for a %s key, before the body is read or the service called',
      async (_label, headers) => {
        const { app, requests } = buildApp();
        for (const body of [BODY, 'not json']) {
          const response = await post(app, body, headers);
          expect(response.status).toBe(422);
          const error = (await response.json()).error;
          expect(error.code).toBe('validation_failed');
          expect(Object.keys(error.fields)).toEqual(['Idempotency-Key']);
        }
        expect(requests).toHaveLength(0);
      }
    );

    it('accepts a key of 128 printable characters and forwards it exactly', async () => {
      const key = 'z'.repeat(128);
      const { app, requests } = buildApp();
      expect((await post(app, BODY, { 'Idempotency-Key': key })).status).toBe(201);
      expect(requests[0]!.idempotencyKey).toBe(key);
    });

    it('answers 200 with the same body for a replay', async () => {
      const { app } = buildApp({ replayed: true });
      const response = await post(app, BODY);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(CREATED);
    });
  });

  describe('request body', () => {
    it('answers 400 for malformed JSON and 422 with field messages for an invalid body', async () => {
      const { app, requests } = buildApp();
      const malformed = await post(app, '{nope');
      expect(malformed.status).toBe(400);
      expect((await malformed.json()).error.code).toBe('malformed_request');

      const invalid = await post(app, { name: '', variants: [] });
      expect(invalid.status).toBe(422);
      const error = (await invalid.json()).error;
      expect(error.code).toBe('validation_failed');
      expect(Object.keys(error.fields)).toEqual(expect.arrayContaining(['name', 'variants']));
      expect(requests).toHaveLength(0);
    });

    it.each([
      ['a workspace id', { workspaceId: OTHER_WORKSPACE_ID }],
      ['an id', { id: 'x' }],
      ['a currency', { currency: 'USD' }],
      ['a status', { status: 'archived' }],
    ])('refuses a body that tries to set %s', async (_label, extra) => {
      const { app, requests } = buildApp();
      const response = await post(app, { ...BODY, ...extra });
      expect(response.status).toBe(422);
      expect(requests).toHaveLength(0);
    });

    it('refuses server-owned stock on a variant', async () => {
      const { app, requests } = buildApp();
      const response = await post(app, {
        name: 'Kurta',
        variants: [{ salePriceMinor: 100, onHand: 50, reserved: 0 }],
      });
      expect(response.status).toBe(422);
      expect(requests).toHaveLength(0);
    });
  });

  describe('service call', () => {
    it('passes the verified workspace, member and session user, never body-supplied identifiers, and answers 201', async () => {
      const { app, requests } = buildApp();
      const response = await post(app, BODY);
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual(CREATED);
      expect(requests).toEqual([
        {
          actor: { workspaceId: WORKSPACE_ID, memberId: MEMBER_ID, userId: USER_ID },
          idempotencyKey: KEY,
          input: { ...BODY, variants: [{ ...BODY.variants[0], taxBasisPoints: 0 }] },
        },
      ]);
    });
  });

  describe('error translation', () => {
    /** Builds an app whose creator rejects with the given error. */
    function failing(error: Error) {
      return buildApp({
        createProduct: async () => {
          throw error;
        },
      }).app;
    }

    it('maps a forbidden refusal from the service to 403', async () => {
      const response = await post(failing(new ProductRequestError('forbidden')), BODY);
      expect(response.status).toBe(403);
      expect((await response.json()).error.code).toBe('forbidden');
    });

    it('maps a SKU conflict to 409 with the field path', async () => {
      const fields = {
        'variants.0.sku': 'A variant with this SKU already exists in this workspace.',
      };
      const response = await post(failing(new ProductRequestError('sku_conflict', fields)), BODY);
      expect(response.status).toBe(409);
      expect((await response.json()).error).toMatchObject({ code: 'sku_conflict', fields });
    });

    it('maps an idempotency conflict to 409 with its own code, distinct from a SKU conflict', async () => {
      const response = await post(failing(new ProductRequestError('idempotency_conflict')), BODY);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: {
          code: 'idempotency_conflict',
          message: 'This request does not match the original.',
        },
      });
    });

    it('maps a service validation failure to 422 with its fields', async () => {
      const fields = { currency: 'unsupported' };
      const response = await post(
        failing(new ProductRequestError('validation_failed', fields)),
        BODY
      );
      expect(response.status).toBe(422);
      expect((await response.json()).error).toMatchObject({ code: 'validation_failed', fields });
    });

    it('answers 500 with a generic envelope and leaks nothing from an unexpected error', async () => {
      const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        const response = await post(
          failing(new Error('connect ECONNREFUSED postgres://user:secret@db/prod')),
          BODY
        );
        expect(response.status).toBe(500);
        const text = await response.text();
        expect(text).not.toContain('secret');
        expect(text).not.toContain('postgres');
        expect(JSON.parse(text).error.code).toBe('internal_error');
      } finally {
        spy.mockRestore();
      }
    });
  });

  describe('composed app', () => {
    it('answers the order POST with 503 while the catalog GET answers 200, and GET stays read-only', async () => {
      const { app, requests, orderCreate, orderConfirm } = buildApp({
        role: WorkspaceRole.AGENT,
        createEnabled: true,
        // The catalog GET's actor re-check comes first, then its (empty) page.
        results: [[{ role: WorkspaceRole.AGENT }], []],
      });
      const orderResponse = await app.request('/api/workspaces/' + WORKSPACE_ID + '/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': 'key-1' },
        body: JSON.stringify({}),
      });
      expect(orderResponse.status).toBe(503);
      const confirmation = await app.request(
        '/api/workspaces/' + WORKSPACE_ID + '/orders/' + randomUUID() + '/confirm',
        { method: 'POST' }
      );
      expect(confirmation.status).toBe(503);
      expect(orderConfirm).not.toHaveBeenCalled();
      const catalogResponse = await app.request(PATH);
      expect(catalogResponse.status).toBe(200);
      expect(await catalogResponse.json()).toEqual({ items: [], cursor: null });
      expect(orderCreate).not.toHaveBeenCalled();
      expect(requests).toHaveLength(0);
    });

    it('does not expose write verbs other than POST on the collection', async () => {
      const { app } = buildApp();
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        const response = await app.request(PATH, { method });
        expect(response.status).toBe(404);
      }
    });
  });
});
