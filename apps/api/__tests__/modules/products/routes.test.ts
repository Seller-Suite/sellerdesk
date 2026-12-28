import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createProductRoutes } from '../../../src/modules/products/routes';
import { createFakeDatabase, argsOf } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const productId = randomUUID();
const base = '/api/workspaces/' + workspaceId + '/products';

/** Mounts the real router with controlled query results and synthetic membership. */
function setup(results: unknown[]) {
  const fake = createFakeDatabase(results);
  const app = new Hono().route(
    '/',
    createProductRoutes({
      db: fake.db,
      getSessionUser: async (headers) =>
        headers.has('anonymous') ? null : { id: 'synthetic', name: 'Seller', role: 'user' },
      findMembership: async (id) =>
        id === workspaceId ? { memberId: randomUUID(), role: WorkspaceRole.AGENT } : null,
      createProduct: async () => {
        throw new Error('reads never create products');
      },
      adjustStock: async () => {
        throw new Error('reads never adjust stock');
      },
      createEnabled: false,
    })
  );
  return { app, calls: fake.calls };
}

describe('catalog HTTP requests', () => {
  it('rejects invalid filters, missing sessions and inaccessible workspaces before accessing data', async () => {
    const { app, calls } = setup([]);
    expect((await app.request(base, { headers: { anonymous: '1' } })).status).toBe(401);
    expect((await app.request(base.replace(workspaceId, randomUUID()))).status).toBe(404);
    for (const query of [
      'limit=0',
      'limit=101',
      'cursor=bad',
      'offset=1',
      'q=abc%00x',
      'limit=1&limit=2',
    ]) {
      expect((await app.request(base + '?' + query)).status).toBe(422);
    }
    expect((await app.request(base + '/variants?productId=bad')).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it('bounds products, returns cursor and never reserves during reads', async () => {
    const first = { id: productId, name: 'Cotton', description: null, category: null, version: 1 };
    const second = { ...first, id: randomUUID() };
    const { app, calls } = setup([[first, second], [second], []]);
    const response = await app.request(base + '?limit=1&q=100%25');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [first], cursor: first.id });
    expect(await (await app.request(base + '?limit=1&cursor=' + first.id)).json()).toEqual({
      items: [second],
      cursor: null,
    });
    expect(await (await app.request(base)).json()).toEqual({ items: [], cursor: null });
    expect(argsOf(calls, 'limit')).toEqual([[2], [2], [26]]);
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('derives available stock from exact counts and returns a bounded variant page', async () => {
    const row = {
      id: randomUUID(),
      productId,
      productName: 'Cotton',
      label: 'Blue',
      sku: 'SKU',
      currency: 'INR',
      salePriceMinor: 12000,
      taxBasisPoints: 500,
      onHand: 10,
      reserved: 4,
      version: 1,
    };
    const { app, calls } = setup([[row], []]);
    expect(
      await (await app.request(base + '/variants?productId=' + productId + '&q=blue')).json()
    ).toEqual({ items: [{ ...row, available: 6 }], cursor: null });
    expect(await (await app.request(base + '/variants?cursor=' + row.id)).json()).toEqual({
      items: [],
      cursor: null,
    });
    expect(argsOf(calls, 'innerJoin')).toHaveLength(4);
    expect(argsOf(calls, 'update')).toEqual([]);
  });
});
