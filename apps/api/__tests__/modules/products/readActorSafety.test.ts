import { randomUUID } from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import type { Database } from '@repo/database';
import { Hono } from 'hono';

import { authorizeCatalogReader } from '../../../src/modules/products/authorizeCatalogReader';
import { CatalogReadRefusal } from '../../../src/modules/products/errors';
import {
  listOptionNames,
  listOptionValues,
  listProducts,
  listVariants,
} from '../../../src/modules/products/queries';
import { createProductRoutes } from '../../../src/modules/products/routes';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { overrideTransaction } from '../../utils/overrideTransaction';

const workspaceId = randomUUID();
const memberId = randomUUID();
const userId = randomUUID();
const actor = {
  workspaceId,
  memberId,
  actorUserId: userId,
  permissions: ['products.read' as const],
};

/** Spies on the transaction call so a test can see the isolation options a read asked for. */
function spyOnTransaction(db: Database) {
  const configs: unknown[] = [];
  const spied = overrideTransaction(db, (run, config) => {
    configs.push(config);
    return db.transaction(run, config);
  });
  return { db: spied, configs };
}

describe('catalog read actor check (database-free)', () => {
  it('asks for a read-only repeatable-read snapshot on all four reads and checks the actor first', async () => {
    const row = { role: WorkspaceRole.AGENT };
    const fake = createFakeDatabase([[row], [], [row], [], [row], [], [row], []]);
    const { db, configs } = spyOnTransaction(fake.db);
    await listProducts(db, actor, {});
    await listVariants(db, actor, {});
    await listOptionNames(db, actor, {});
    await listOptionValues(db, actor, randomUUID(), {});
    expect(configs).toEqual(
      Array(4).fill({ isolationLevel: 'repeatable read', accessMode: 'read only' })
    );
    // One actor select, then one page select, per read; no locks are taken in a read-only snapshot.
    expect(argsOf(fake.calls, 'for')).toEqual([]);
    expect(argsOf(fake.calls, 'limit')).toHaveLength(4);
  });

  it('reads nothing after a refusal: a missing member is not-found and an unknown stored role is forbidden', async () => {
    const missing = createFakeDatabase([[]]);
    await expect(listProducts(missing.db, actor, {})).rejects.toEqual(
      new CatalogReadRefusal('workspace_not_found')
    );
    expect(argsOf(missing.calls, 'limit')).toEqual([]);

    const unknownRole = createFakeDatabase([[{ role: 'not-a-role' }]]);
    await expect(listVariants(unknownRole.db, actor, {})).rejects.toEqual(
      new CatalogReadRefusal('forbidden')
    );
    expect(argsOf(unknownRole.calls, 'limit')).toEqual([]);
  });

  it('narrows by the claimed permissions and refuses non-UUID identifiers before any query', async () => {
    const claimless = createFakeDatabase([[{ role: WorkspaceRole.OWNER }]]);
    await expect(
      claimless.db.transaction((tx) => authorizeCatalogReader(tx, { ...actor, permissions: [] }))
    ).rejects.toMatchObject({ kind: 'forbidden' });

    const bad = createFakeDatabase([]);
    for (const patch of [
      { workspaceId: 'x' },
      { memberId: 'x' },
      { actorUserId: 'synthetic-user' },
    ]) {
      await expect(
        bad.db.transaction((tx) => authorizeCatalogReader(tx, { ...actor, ...patch }))
      ).rejects.toMatchObject({ kind: 'workspace_not_found' });
    }
    expect(bad.calls).toEqual([]);
  });
});

describe('catalog read routes answer a refused actor with the guards’ own envelopes', () => {
  /** Mounts the real routes over a fake database whose first result is the actor re-check. */
  function setup(results: unknown[]) {
    const fake = createFakeDatabase(results);
    const app = new Hono().route(
      '/',
      createProductRoutes({
        db: fake.db,
        getSessionUser: async () => ({ id: userId, name: 'Seller', role: 'user' }),
        findMembership: async (id) =>
          id === workspaceId ? { memberId, role: WorkspaceRole.AGENT } : null,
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
  const path = `/api/workspaces/${workspaceId}/products`;

  it('answers 404 and 403 privately, with no rows, and never runs the page query', async () => {
    const gone = setup([[]]);
    const goneResponse = await gone.app.request(path);
    expect(goneResponse.status).toBe(404);
    expect(goneResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(await goneResponse.json()).toEqual({
      error: { code: 'workspace_not_found', message: 'Workspace not found.' },
    });
    expect(argsOf(gone.calls, 'limit')).toEqual([]);

    const forbidden = setup([[{ role: 'not-a-role' }]]);
    const forbiddenResponse = await forbidden.app.request(`${path}/variants`);
    expect(forbiddenResponse.status).toBe(403);
    expect(await forbiddenResponse.json()).toEqual({
      error: { code: 'forbidden', message: 'You do not have permission to do this.' },
    });
    expect(argsOf(forbidden.calls, 'limit')).toEqual([]);
  });

  it('rethrows an unexpected database failure instead of reporting it as a refusal', async () => {
    const failing = setup([[{ role: WorkspaceRole.AGENT }], new Error('connection lost')]);
    const response = await failing.app.request(path);
    expect(response.status).toBe(500);
  });
});
