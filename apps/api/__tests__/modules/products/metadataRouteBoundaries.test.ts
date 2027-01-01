import { WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';

import { createProductRoutes } from '../../../src/modules/products/routes';

const ids = {
  workspace: '11111111-1111-4111-8111-111111111111',
  product: '22222222-2222-4222-8222-222222222222',
  member: '33333333-3333-4333-8333-333333333333',
  user: '44444444-4444-4444-8444-444444444444',
};

describe('actual catalog metadata route preflight', () => {
  function setup(enabled: boolean, role = WorkspaceRole.ADMIN, metadataEditEnabled = enabled) {
    const transaction = jest.fn(() => {
      throw new Error('Refused request touched the database');
    });
    const app = new Hono().route(
      '/',
      createProductRoutes({
        db: { transaction } as unknown as Database,
        getSessionUser: async (headers) =>
          headers.has('x-test-auth') ? { id: ids.user, name: 'Seller', role: 'user' } : null,
        findMembership: async (id) =>
          id === ids.workspace ? { memberId: ids.member, role } : null,
        createProduct: async () => {
          throw new Error('unexpected create');
        },
        adjustStock: async () => {
          throw new Error('unexpected adjustment');
        },
        createEnabled: enabled,
        metadataEditEnabled,
        stockAdjustEnabled: false,
      })
    );
    const request = (raw: string, auth = true, workspace = ids.workspace) =>
      app.request(`/api/workspaces/${workspace}/products/${ids.product}/metadata`, {
        method: 'PATCH',
        body: raw,
        headers: { 'content-type': 'application/json', ...(auth ? { 'x-test-auth': '1' } : {}) },
      });
    return { request, transaction };
  }

  it('refuses before a body is parsed if the catalog write gate is off', async () => {
    const { request, transaction } = setup(false);
    const res = await request('{malformed');
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses unauthenticated, read-only, malformed or cross-workspace requests before DB access', async () => {
    const forbidden = setup(true, WorkspaceRole.AGENT);
    expect((await forbidden.request('{}')).status).toBe(403);
    expect(forbidden.transaction).not.toHaveBeenCalled();
    const owner = setup(true);
    expect((await owner.request('{}', false)).status).toBe(401);
    expect((await owner.request('{}', true, ids.member)).status).toBe(404);
    expect((await owner.request('{malformed')).status).toBe(400);
    expect((await owner.request('{}')).status).toBe(422);
    expect(owner.transaction).not.toHaveBeenCalled();
  });
});

it('creation authorization never implicitly enables metadata edit', async () => {
  // Existing callers omit the separate opt-in.
  const transaction = jest.fn();
  const app = new Hono().route(
    '/',
    createProductRoutes({
      db: { transaction } as unknown as Database,
      getSessionUser: async () => ({ id: ids.user, name: 'Seller', role: 'user' }),
      findMembership: async () => ({ memberId: ids.member, role: WorkspaceRole.ADMIN }),
      createProduct: async () => {
        throw new Error('unexpected create');
      },
      adjustStock: async () => {
        throw new Error('unexpected adjustment');
      },
      createEnabled: true,
      stockAdjustEnabled: false,
    })
  );
  const res = await app.request(
    `/api/workspaces/${ids.workspace}/products/${ids.product}/metadata`,
    { method: 'PATCH', body: '{}' }
  );
  expect(res.status).toBe(503);
  expect(transaction).not.toHaveBeenCalled();
});
