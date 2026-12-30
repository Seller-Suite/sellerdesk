import { WorkspaceRole, type StockHistoryResponse } from '@repo/contracts';
import { Hono } from 'hono';

import { createApp } from '../../../src/app';
import { createInventoryRoutes } from '../../../src/modules/inventory/routes';
import { createWorkspaceRoutes } from '../../../src/modules/workspaces/routes';
import type { StockHistoryReader } from '../../../src/modules/inventory/types';
import { MEMBER_ID, TEST_USER, WORKSPACE_ID } from '../../utils/workspaceTestApp';

const EMPTY_PAGE: StockHistoryResponse = {
  items: [],
  nextCursor: null,
  access: { order: true, actor: true, note: true },
};
const PATH = `/api/workspaces/${WORKSPACE_ID}/inventory/stock-movements`;

/** Mounts the inventory routes inside the real app, beside empty stand-ins for every other module. */
function buildApp(reader: StockHistoryReader, signedIn = true) {
  return createApp({
    corsOrigins: [],
    authHandler: new Hono() as never,
    inboxRoutes: new Hono() as never,
    productRoutes: new Hono() as never,
    workspaceRoutes: new Hono() as never,
    inventoryRoutes: createInventoryRoutes({
      getSessionUser: async () => (signedIn ? TEST_USER : null),
      findMembership: async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.ADMIN }),
      readStockHistory: reader,
    }),
  });
}

describe('stock history inside the composed app', () => {
  it('serves the history under the real prefix with a request id and no caching', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, Parameters<StockHistoryReader>>(
      async () => EMPTY_PAGE
    );
    const response = await buildApp(reader).request(`${PATH}?limit=5`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(await response.json()).toEqual(EMPTY_PAGE);
    expect(reader.mock.calls[0]![0]).toMatchObject({
      workspaceId: WORKSPACE_ID,
      query: { limit: 5 },
    });
  });

  it.each(['from', 'to'])(
    'refuses year zero in the %s bound before reading history',
    async (field) => {
      const reader = jest.fn<ReturnType<StockHistoryReader>, Parameters<StockHistoryReader>>(
        async () => EMPTY_PAGE
      );
      const response = await buildApp(reader).request(`${PATH}?${field}=0000-01-01T00:00:00.000Z`);
      expect(response.status).toBe(422);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toMatchObject({
        error: { code: 'validation_failed', fields: { [field]: expect.any(String) } },
      });
      expect(reader).not.toHaveBeenCalled();
    }
  );

  it('passes the year 0001 boundary and valid leap date to the reader', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, Parameters<StockHistoryReader>>(
      async () => EMPTY_PAGE
    );
    const from = '0001-01-01T00:00:00.001Z';
    const to = '2000-02-29T23:59:59.999Z';
    expect((await buildApp(reader).request(`${PATH}?from=${from}&to=${to}`)).status).toBe(200);
    expect(reader.mock.calls[0]![0]).toMatchObject({ query: { from, to } });
  });

  it('is absent when no inventory routes are supplied', async () => {
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: new Hono() as never,
    });
    expect((await app.request(PATH)).status).toBe(404);
  });

  it('answers an unexpected failure with the generic 500, no detail, and still no caching', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const response = await buildApp(async () => {
        throw new Error('database password is hunter2');
      }).request(PATH);
      expect(response.status).toBe(500);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      const text = await response.text();
      expect(text).not.toContain('hunter2');
      expect(JSON.parse(text).error.code).toBe('internal_error');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('answers 401 without a session and never reads', async () => {
    const reader = jest.fn<ReturnType<StockHistoryReader>, []>();
    const response = await buildApp(reader, false).request(PATH);
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(reader).not.toHaveBeenCalled();
  });

  it('coexists with the real workspace router mounted at the shared prefix', async () => {
    const listWorkspaces = jest.fn(async () => []);
    const getSessionUser = async () => TEST_USER;
    const reader = jest.fn<ReturnType<StockHistoryReader>, Parameters<StockHistoryReader>>(
      async () => EMPTY_PAGE
    );
    const app = createApp({
      corsOrigins: [],
      authHandler: new Hono() as never,
      inboxRoutes: new Hono() as never,
      productRoutes: new Hono() as never,
      workspaceRoutes: createWorkspaceRoutes({
        getSessionUser,
        findMembership: async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.ADMIN }),
        listWorkspaces,
        createWorkspace: jest.fn(),
        listMembers: jest.fn(),
      }),
      inventoryRoutes: createInventoryRoutes({
        getSessionUser,
        findMembership: async () => ({ memberId: MEMBER_ID, role: WorkspaceRole.ADMIN }),
        readStockHistory: reader,
      }),
    });
    expect((await app.request(PATH)).status).toBe(200);
    expect(reader).toHaveBeenCalledTimes(1);
    const workspaces = await app.request('/api/workspaces');
    expect(workspaces.status).toBe(200);
    expect(listWorkspaces).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(1);
  });
});
