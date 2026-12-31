import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import { Hono } from 'hono';

import { createProductRoutes } from '../../../src/modules/products/routes';
import { createFakeDatabase, argsOf } from '../../utils/fakeDatabase';

const workspaceId = randomUUID();
const sessionUserId = randomUUID();
const productId = randomUUID();
const base = '/api/workspaces/' + workspaceId + '/products';

/** One request's queued results: the actor re-check the snapshot makes first, then that request's data queries in order. */
function authed(...queries: unknown[]) {
  return [[{ role: WorkspaceRole.AGENT }], ...queries];
}

/** Mounts the real router with controlled query results (one authed group per database-touching request) and synthetic membership. */
function setup(...requests: unknown[][]) {
  const fake = createFakeDatabase(requests.flat());
  const app = new Hono().route(
    '/',
    createProductRoutes({
      db: fake.db,
      getSessionUser: async (headers) =>
        headers.has('anonymous') ? null : { id: sessionUserId, name: 'Seller', role: 'user' },
      findMembership: async (id) =>
        id === workspaceId ? { memberId: randomUUID(), role: WorkspaceRole.AGENT } : null,
      createProduct: async () => {
        throw new Error('reads never create products');
      },
      adjustStock: async () => {
        throw new Error('reads never adjust stock');
      },
      createEnabled: false,
      stockAdjustEnabled: false,
    })
  );
  return { app, calls: fake.calls };
}

describe('catalog HTTP requests', () => {
  it('rejects invalid filters, missing sessions and inaccessible workspaces before accessing data', async () => {
    const { app, calls } = setup();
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
    const { app, calls } = setup(authed([first, second]), authed([second]), authed([]));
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
    const { app, calls } = setup(authed([row], []), authed([]));
    expect(
      await (await app.request(base + '/variants?productId=' + productId + '&q=blue')).json()
    ).toEqual({ items: [{ ...row, available: 6 }], cursor: null });
    expect(await (await app.request(base + '/variants?cursor=' + row.id)).json()).toEqual({
      items: [],
      cursor: null,
    });
    // Two joins per variants query, plus one per request for the actor's member-and-workspace re-check.
    expect(argsOf(calls, 'innerJoin')).toHaveLength(6);
    expect(argsOf(calls, 'update')).toEqual([]);
  });

  it('searches literal normalized option names and values through bounded, tenant-checked read routes', async () => {
    const first = { id: randomUUID(), name: 'Flavor' };
    const second = { id: randomUUID(), name: 'Pack' };
    const value = { id: randomUUID(), value: 'Mango' };
    const { app, calls } = setup(
      authed([first, second]),
      authed([second]),
      authed([value]),
      authed([])
    );
    expect(await (await app.request(base + '/options?limit=1&q=ＦＬＡＶ')).json()).toEqual({
      items: [first],
      cursor: first.id,
    });
    expect(await (await app.request(base + '/options?limit=1&cursor=' + first.id)).json()).toEqual({
      items: [second],
      cursor: null,
    });
    expect(
      await (await app.request(base + '/options/' + first.id + '/values?q=MANGO%25')).json()
    ).toEqual({
      items: [value],
      cursor: null,
    });
    expect(
      await (await app.request(base + '/options/' + first.id + '/values?cursor=' + value.id)).json()
    ).toEqual({
      items: [],
      cursor: null,
    });
    expect((await app.request(base + '/options/not-a-uuid/values')).status).toBe(422);
    expect((await app.request(base + '/options?limit=0')).status).toBe(422);
    expect((await app.request(base.replace(workspaceId, randomUUID()) + '/options')).status).toBe(
      404
    );
    expect(argsOf(calls, 'limit')).toEqual([[2], [2], [26], [26]]);
    expect(argsOf(calls, 'insert')).toEqual([]);
  });

  it('includes enriched priced variants on a read without exposing internal cost or workspace', async () => {
    const row = {
      id: randomUUID(),
      productId,
      productName: 'Tea',
      label: 'Mango',
      sku: null,
      currency: 'INR',
      salePriceMinor: 900,
      taxBasisPoints: 0,
      onHand: 10,
      reserved: 2,
      version: 1,
    };
    const s = { nameId: randomUUID(), valueId: randomUUID(), name: 'Flavor', value: 'Mango' };
    const { app } = setup(
      authed(
        [row],
        [{ variantId: row.id, regularPriceMinor: 1000, discountKind: 'flat', discountValue: 100 }],
        [{ variantId: row.id, ...s }]
      )
    );
    const response = await app.request(base + '/variants');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      items: [
        {
          ...row,
          available: 8,
          details: {
            regularPriceMinor: 1000,
            discount: { kind: 'flat', amountMinor: 100 },
            options: [s],
          },
        },
      ],
      cursor: null,
    });
    expect(response.headers.get('cache-control')).toContain('no-store');
  });
});
