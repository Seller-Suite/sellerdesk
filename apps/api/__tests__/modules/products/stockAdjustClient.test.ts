import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

// Test-only imports of the typed client. Server package gains no runtime/client dependency.
import { adjustStock } from '../../../../../packages/api-client/src/adjustStock';
import { createApiClient } from '../../../../../packages/api-client/src/client';
import { createApp } from '../../../src/app';
import { createProductRoutes } from '../../../src/modules/products/routes';
import type { StockAdjuster } from '../../../src/modules/productManagement/types';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import { createFakeDatabase } from '../../utils/fakeDatabase';

const scope = {
  workspaceId: '264442ff-4708-4ce5-84f6-999c19cc06d8',
  variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
};
const userId = '276f26f0-e51a-4412-933e-d2af547ed224';
const memberId = '27c192dc-2546-4504-a680-8773a763bfd4';
const key = 'TEST-ONLY-stock-key';
const input = { quantity: -5, reason: 'Stocktake correction' };
const createdAt = '2026-12-30T00:00:00.000Z';
const result = {
  adjustment: {
    id: 'b768e396-87dd-4530-a28b-7afa0cd66bbb',
    variantId: scope.variantId,
    ...input,
    createdAt,
  },
  variant: {
    id: scope.variantId,
    productId: 'c50e064e-0394-4e4d-a3f7-4dd3499db5e4',
    sku: 'TEST-ONLY-SKU',
    label: null,
    status: 'active' as const,
    stock: { onHand: 15, reserved: 4, available: 11 },
    version: 2,
    updatedAt: createdAt,
  },
};

type Options = {
  signedIn?: boolean;
  isMember?: boolean;
  role?: WorkspaceRole;
  enabled?: boolean;
};

/** Runs the actual app/router/authorization/validation against a synthetic service, entirely in process. */
function setup({
  signedIn = true,
  isMember = true,
  role = WorkspaceRole.ADMIN,
  enabled = true,
}: Options = {}) {
  const adjuster = jest
    .fn<ReturnType<StockAdjuster>, Parameters<StockAdjuster>>()
    .mockResolvedValue({ ...result, replayed: false });
  const app = createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    orderRoutes: new Hono() as never,
    productRoutes: createProductRoutes({
      db: createFakeDatabase([]).db,
      getSessionUser: async () =>
        signedIn ? { id: userId, name: 'TEST-ONLY Seller', role: 'user' } : null,
      findMembership: async (workspaceId) =>
        isMember && workspaceId === scope.workspaceId ? { memberId, role } : null,
      createEnabled: enabled,
      stockAdjustEnabled: enabled,
      createProduct: jest.fn(),
      adjustStock: adjuster,
    }),
  });
  const statuses: number[] = [];
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (url, init) => {
      const response = await app.request(new Request(url, init));
      statuses.push(response.status);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      return response;
    }
  );
  return {
    client: createApiClient('http://api.test', { fetch: fetchMock }),
    adjuster,
    fetchMock,
    statuses,
  };
}

describe('typed client through actual mounted stock-adjust route', () => {
  it('sends only the canonical request; route owns actor and 201/200 semantics', async () => {
    const { client, adjuster, statuses } = setup();
    await expect(
      adjustStock(
        client,
        scope,
        { ...input, reason: '  Stocktake correction  ' },
        { idempotencyKey: key }
      )
    ).resolves.toEqual({ ...result, replayed: false });
    expect(adjuster).toHaveBeenCalledWith({
      actor: { workspaceId: scope.workspaceId, userId, memberId },
      variantId: scope.variantId,
      idempotencyKey: key,
      input,
    });
    const later = {
      ...result,
      variant: { ...result.variant, stock: { onHand: 12, reserved: 4, available: 8 }, version: 3 },
    };
    adjuster.mockResolvedValueOnce({ ...later, replayed: true });
    await expect(adjustStock(client, scope, input, { idempotencyKey: key })).resolves.toEqual({
      ...later,
      replayed: true,
    });
    expect(statuses).toEqual([201, 200]);
    expect(adjuster).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ signedIn: false }, 401],
    [{ role: WorkspaceRole.AGENT }, 403],
    [{ isMember: false }, 404],
    [{ enabled: false }, 503],
  ] as const)(
    'honors actual route membership, role and gate refusals %#',
    async (options, status) => {
      const { client, adjuster, fetchMock } = setup(options);
      await expect(
        adjustStock(client, scope, input, { idempotencyKey: key })
      ).rejects.toMatchObject({ status });
      expect(adjuster).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('retains the real route conflict envelope and does not retry', async () => {
    const { client, adjuster, fetchMock } = setup();
    adjuster.mockRejectedValueOnce(new ProductRequestError('idempotency_conflict'));
    await expect(adjustStock(client, scope, input, { idempotencyKey: key })).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_conflict',
    });
    expect(adjuster).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
