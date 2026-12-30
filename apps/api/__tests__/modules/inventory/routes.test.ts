import {
  STOCK_HISTORY_CURSOR_MESSAGE,
  WorkspaceRole,
  type StockHistoryResponse,
} from '@repo/contracts';
import type { Database } from '@repo/database';

import { StockHistoryRequestError } from '../../../src/modules/inventory/errors';
import { readStockHistory } from '../../../src/modules/inventory/readStockHistory';
import { createInventoryRoutes } from '../../../src/modules/inventory/routes';
import type { StockHistoryReader } from '../../../src/modules/inventory/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const EMPTY_PAGE: StockHistoryResponse = {
  items: [],
  nextCursor: null,
  access: { order: true, actor: true, note: true },
};
const USER_ID = '9b2f4c1d-7e3a-4f58-8a6b-2d1c0e9f8a7b';
const PATH = `/api/workspaces/${WORKSPACE_ID}/inventory/stock-movements`;

/** Builds the routes with a stub reader and a signed-in member of the given role (or none). */
function buildRoutes(
  reader: StockHistoryReader,
  { signedIn = true, role = WorkspaceRole.ADMIN as WorkspaceRole | null } = {}
) {
  return createInventoryRoutes({
    getSessionUser: async () => (signedIn ? TEST_USER : null),
    findMembership: async () => (role ? { memberId: MEMBER_ID, role } : null),
    readStockHistory: reader,
  });
}

describe('GET stock-movements', () => {
  it('passes session identity and parsed filters to the reader and disables caching', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, Parameters<StockHistoryReader>>(
      async () => EMPTY_PAGE
    );
    const response = await buildRoutes(reader).request(
      `${PATH}?limit=10&variantId=${WORKSPACE_ID.toUpperCase()}`
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual(EMPTY_PAGE);
    expect(reader).toHaveBeenCalledTimes(1);
    const request = reader.mock.calls[0]![0];
    expect(request).toMatchObject({
      workspaceId: WORKSPACE_ID,
      memberId: MEMBER_ID,
      userId: TEST_USER.id,
      query: { limit: 10, variantId: WORKSPACE_ID },
    });
    expect(request.permissions).toContain('products.read');
  });

  it('answers 401 without a session and never reads', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildRoutes(reader, { signedIn: false }).request(PATH);
    expect(response.status).toBe(401);
    expect(reader).not.toHaveBeenCalled();
  });

  it('answers 404 for a workspace the caller is not a member of', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildRoutes(reader, { role: null }).request(PATH);
    expect(response.status).toBe(404);
    expect(reader).not.toHaveBeenCalled();
  });

  it('answers 404 for a malformed workspace id', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildRoutes(reader).request(
      '/api/workspaces/nope/inventory/stock-movements'
    );
    expect(response.status).toBe(404);
    expect(reader).not.toHaveBeenCalled();
  });

  it('answers 422 naming each invalid filter and never reads', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildRoutes(reader).request(
      `${PATH}?limit=101&productId=nope&workspaceId=${WORKSPACE_ID}`
    );
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.error.code).toBe('validation_failed');
    expect(Object.keys(body.error.fields)).toEqual(expect.arrayContaining(['limit', 'productId']));
    expect(reader).not.toHaveBeenCalled();
  });

  it('maps a refused read to 403 and a bad cursor to 422', async () => {
    const forbidden = await buildRoutes(async () => {
      throw new StockHistoryRequestError('forbidden');
    }).request(PATH);
    expect(forbidden.status).toBe(403);

    const invalid = await buildRoutes(async () => {
      throw new StockHistoryRequestError('validation_failed', { cursor: 'bad' });
    }).request(PATH);
    expect(invalid.status).toBe(422);
    expect((await invalid.json()).error.fields).toEqual({ cursor: 'bad' });
  });

  it('rethrows an unexpected error for the app error handler instead of answering it', async () => {
    const routes = buildRoutes(async () => {
      throw new Error('boom');
    });
    await expect(routes.request(PATH)).rejects.toThrow('boom');
  });

  it('marks every handled refusal private and uncacheable', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const expectNoStore = (response: Response) =>
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    expectNoStore(await buildRoutes(reader, { signedIn: false }).request(PATH));
    expectNoStore(await buildRoutes(reader, { role: null }).request(PATH));
    expectNoStore(await buildRoutes(reader).request(`${PATH}?limit=0`));
    expectNoStore(await buildRoutes(reader).request(`${PATH}?cursor=not%20a%20token`));
    expectNoStore(
      await buildRoutes(async () => {
        throw new StockHistoryRequestError('forbidden');
      }).request(PATH)
    );
    expectNoStore(
      await buildRoutes(async () => {
        throw new StockHistoryRequestError('validation_failed', { cursor: 'bad' });
      }).request(PATH)
    );
    expectNoStore(
      await buildRoutes(reader, { role: WorkspaceRole.AGENT }).request(PATH, { method: 'POST' })
    );
    expect(reader).not.toHaveBeenCalled();
  });

  it('refuses a malformed or over-long page token before reading, with one generic message', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    for (const cursor of ['has%20space', 'a'.repeat(257), 'ab.cd']) {
      const response = await buildRoutes(reader).request(`${PATH}?cursor=${cursor}`);
      expect(response.status).toBe(422);
      expect((await response.json()).error.fields.cursor).toBe(STOCK_HISTORY_CURSOR_MESSAGE);
    }
    expect(reader).not.toHaveBeenCalled();
  });

  it('refuses a time filter finer than a millisecond before reading', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildRoutes(reader).request(`${PATH}?to=2026-01-01T00:00:00.1231Z`);
    expect(response.status).toBe(422);
    expect(Object.keys((await response.json()).error.fields)).toEqual(['to']);
    expect(reader).not.toHaveBeenCalled();
  });

  it('has no write path', async () => {
    const routes = buildRoutes(async () => EMPTY_PAGE);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect((await routes.request(PATH, { method })).status).toBe(404);
    }
  });
});

describe('readStockHistory guards', () => {
  const unusedDb = {} as Database;
  const query = { limit: 25 };

  it('refuses a user id that is not a uuid before touching the database', async () => {
    await expect(
      readStockHistory(unusedDb, {
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        userId: 'user-1',
        permissions: ['products.read'],
        query,
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('refuses before touching the database without products.read or with a malformed id', async () => {
    await expect(
      readStockHistory(unusedDb, {
        workspaceId: WORKSPACE_ID,
        memberId: MEMBER_ID,
        userId: USER_ID,
        permissions: ['orders.read'],
        query,
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      readStockHistory(unusedDb, {
        workspaceId: 'nope',
        memberId: MEMBER_ID,
        userId: USER_ID,
        permissions: ['products.read'],
        query,
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      readStockHistory(unusedDb, {
        workspaceId: WORKSPACE_ID,
        memberId: 'nope',
        userId: USER_ID,
        permissions: ['products.read'],
        query,
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });
});
