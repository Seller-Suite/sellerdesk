import { PRODUCT_EDIT_MAX_EXPECTED_VERSION, WorkspaceRole, type Permission } from '@repo/contracts';
import { products, workspaceMembers, workspaces, type Database } from '@repo/database';
import { type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';

import {
  editProductMetadata,
  type EditProductMetadataRequest,
} from '../../../src/modules/productManagement/editProductMetadata';
import { catalogWritePolicy } from '../../../src/modules/productManagement/policy';
import {
  readProductMetadata,
  readProductMetadataReadiness,
} from '../../../src/modules/productManagement/readProductMetadata';
import { createProductRoutes } from '../../../src/modules/products/routes';

const actor = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
};
const productId = '44444444-4444-4444-8444-444444444444';
const input = {
  expectedMemberId: actor.memberId,
  expectedUserId: actor.userId,
  expectedVersion: 7,
  name: ' Linen shirt ',
  description: null,
  category: ' Shirts ',
};
const product = {
  id: productId,
  name: 'Linen shirt',
  description: null,
  category: 'Shirts',
  version: 8,
};
const request: EditProductMetadataRequest = { actor, productId, input };
const readActor = {
  workspaceId: actor.workspaceId,
  memberId: actor.memberId,
  actorUserId: actor.userId,
  permissions: ['products.read'] as Permission[],
};

type Fixtures = {
  member?: { role: string }[];
  current?: { version: number }[];
  updated?: (typeof product)[];
  read?: (typeof product)[];
};

/** Minimal transaction boundary double. Actual predicates, projections and locks are still
 * composed by the production services. The separate real-PG tests cover real row concurrency. */
function fixture({
  member = [{ role: WorkspaceRole.ADMIN }],
  current = [{ version: 7 }],
  updated = [product],
  read = [product],
}: Fixtures = {}) {
  const memberFor = jest.fn(async (_mode: unknown, _options?: unknown) => member);
  const memberWhere = jest.fn((_predicate: unknown) =>
    Object.assign(Promise.resolve(member), { for: memberFor })
  );
  const memberJoin = jest.fn((_table: unknown, _on: unknown) => ({ where: memberWhere }));
  const productFor = jest.fn(async (_mode: unknown) => current);
  const productWhere = jest.fn((_predicate: unknown) =>
    Object.assign(Promise.resolve(read), { for: productFor })
  );
  const returning = jest.fn(async (_projection: unknown) => updated);
  const updateWhere = jest.fn((_predicate: unknown) => ({ returning }));
  const set = jest.fn((_patch: unknown) => ({ where: updateWhere }));
  const update = jest.fn((_table: unknown) => ({ set }));
  const memberFrom = jest.fn((_table: unknown) => ({ innerJoin: memberJoin }));
  const productFrom = jest.fn((_table: unknown) => ({ where: productWhere }));
  const select = jest
    .fn()
    .mockReturnValueOnce({ from: memberFrom })
    .mockReturnValueOnce({ from: productFrom });
  const tx = { select, update };
  const transaction = jest.fn(async (fn: (transaction: typeof tx) => unknown, _options?: unknown) =>
    fn(tx)
  );
  const db = { transaction } as unknown as Database;
  return {
    db,
    transaction,
    select,
    memberWhere,
    memberFor,
    memberFrom,
    memberJoin,
    productFor,
    productWhere,
    productFrom,
    update,
    set,
    updateWhere,
    returning,
  };
}

const dialect = new PgDialect();
function predicate(call: unknown) {
  return dialect.sqlToQuery(call as SQL);
}

describe('product metadata write service', () => {
  it.each([
    { actor: { ...actor, userId: 'invalid' }, kind: 'forbidden' },
    { productId: 'invalid', kind: 'validation_failed' },
    { input: { ...input, variants: [] }, kind: 'validation_failed' },
    { input: { ...input, expectedMemberId: productId }, kind: 'forbidden' },
    { input: { ...input, expectedUserId: productId }, kind: 'forbidden' },
  ])(
    'refuses malformed or stale caller before opening a transaction: %p',
    async ({ kind, ...change }) => {
      const f = fixture();
      await expect(
        editProductMetadata(f.db, { ...request, ...change }, catalogWritePolicy)
      ).rejects.toMatchObject({ kind });
      expect(f.transaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    { member: [] },
    { member: [{ role: 'not-a-role' }] },
    { member: [{ role: WorkspaceRole.AGENT }] },
  ])(
    'refuses absent or no-longer-authorized current membership before product access: %p',
    async (data) => {
      const f = fixture(data);
      await expect(editProductMetadata(f.db, request, catalogWritePolicy)).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(f.select).toHaveBeenCalledTimes(1);
      expect(f.update).not.toHaveBeenCalled();
    }
  );

  it.each([
    { current: [], kind: 'not_found' },
    { current: [{ version: 8 }], kind: 'version_conflict' },
  ])(
    'refuses missing tenant product or stale version before update: %p',
    async ({ kind, ...data }) => {
      const f = fixture(data);
      await expect(editProductMetadata(f.db, request, catalogWritePolicy)).rejects.toMatchObject({
        kind,
      });
      expect(f.update).not.toHaveBeenCalled();
    }
  );

  it('refuses a CAS update returning no row rather than inferring success', async () => {
    const f = fixture({ updated: [] });
    await expect(editProductMetadata(f.db, request, catalogWritePolicy)).rejects.toMatchObject({
      kind: 'version_conflict',
    });
    expect(f.update).toHaveBeenCalledTimes(1);
  });

  it('locks exact actor and tenant product, increments version and projects only metadata', async () => {
    const f = fixture();
    await expect(editProductMetadata(f.db, request, catalogWritePolicy)).resolves.toEqual({
      actor,
      product,
    });
    expect(f.memberFrom).toHaveBeenCalledWith(workspaceMembers);
    expect(f.memberJoin).toHaveBeenCalledWith(workspaces, expect.anything());
    expect(f.memberFor).toHaveBeenCalledWith('share', { of: [workspaceMembers, workspaces] });
    const memberPredicate = predicate(f.memberWhere.mock.calls[0]![0]);
    expect(memberPredicate.params).toEqual([
      actor.workspaceId,
      actor.memberId,
      actor.userId,
      'active',
    ]);
    expect(memberPredicate.sql).toContain('"removed_at" is null');
    expect(f.productFor).toHaveBeenCalledWith('update');
    expect(predicate(f.productWhere.mock.calls[0]![0]).params).toEqual([
      actor.workspaceId,
      productId,
      'active',
    ]);
    expect(f.update).toHaveBeenCalledWith(products);
    expect(predicate(f.updateWhere.mock.calls[0]![0]).params).toEqual([
      actor.workspaceId,
      productId,
      'active',
      7,
    ]);
    const patch = f.set.mock.calls[0]![0] as Record<string, unknown>;
    expect(patch).toEqual({
      name: 'Linen shirt',
      description: null,
      category: 'Shirts',
      version: expect.anything(),
      updatedAt: expect.any(Date),
    });
    expect(predicate(patch.version).sql).toContain('+ 1');
    expect(f.returning).toHaveBeenCalledWith({
      id: products.id,
      name: products.name,
      description: products.description,
      category: products.category,
      version: products.version,
    });
  });
});

describe('product metadata read service', () => {
  it('rejects malformed product id before accessing DB', async () => {
    const f = fixture();
    await expect(readProductMetadata(f.db, readActor, 'invalid')).resolves.toBeNull();
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    { member: [], permissions: readActor.permissions, kind: 'workspace_not_found' },
    { member: [{ role: 'invalid' }], permissions: readActor.permissions, kind: 'forbidden' },
    { member: [{ role: WorkspaceRole.ADMIN }], permissions: [] as Permission[], kind: 'forbidden' },
  ])(
    'rechecks actor in the snapshot and refuses before reading product: %p',
    async ({ member, permissions, kind }) => {
      const f = fixture({ member });
      await expect(
        readProductMetadata(f.db, { ...readActor, permissions }, productId)
      ).rejects.toMatchObject({ kind });
      expect(f.select).toHaveBeenCalledTimes(1);
    }
  );

  it('returns null for missing active tenant metadata', async () => {
    const f = fixture({ read: [] });
    await expect(readProductMetadata(f.db, readActor, productId)).resolves.toBeNull();
    expect(f.update).not.toHaveBeenCalled();
  });

  it('attests the original actor and product under a read-only snapshot, with exact predicates', async () => {
    const f = fixture();
    await expect(readProductMetadata(f.db, readActor, productId)).resolves.toEqual({
      actor,
      product,
    });
    expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(predicate(f.memberWhere.mock.calls[0]![0]).params).toEqual([
      actor.workspaceId,
      actor.memberId,
      actor.userId,
      'active',
    ]);
    expect(predicate(f.productWhere.mock.calls[0]![0]).params).toEqual([
      actor.workspaceId,
      productId,
      'active',
    ]);
    expect(f.update).not.toHaveBeenCalled();
  });
});

describe('metadata HTTP mapping through actual routes and services', () => {
  function app(db: Database) {
    return new Hono().route(
      '/',
      createProductRoutes({
        db,
        getSessionUser: async () => ({ id: actor.userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId: actor.memberId, role: WorkspaceRole.ADMIN }),
        createProduct: async () => {
          throw new Error('Unexpected create operation');
        },
        adjustStock: async () => {
          throw new Error('Unexpected stock adjustment');
        },
        createEnabled: true,
        stockAdjustEnabled: false,
        metadataEditEnabled: true,
      })
    );
  }
  const path = `/api/workspaces/${actor.workspaceId}/products/${productId}/metadata`;

  it.each([
    { data: { member: [] }, status: 403, body: input },
    { data: { current: [] }, status: 404, body: input },
    { data: { current: [{ version: 8 }] }, status: 409, body: input },
    { data: {}, status: 200, body: input },
  ])(
    'maps the real metadata service result to HTTP status $status',
    async ({ data, status, body }) => {
      const f = fixture(data);
      const response = await app(f.db).request(path, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(status);
      if (status === 200) expect(await response.json()).toEqual({ actor, product });
    }
  );

  it('maps service-level invalid product id to 422', async () => {
    const f = fixture();
    const response = await app(f.db).request(path.replace(productId, 'invalid'), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(422);
    expect(f.transaction).not.toHaveBeenCalled();
  });

  it.each([
    { data: { member: [] }, status: 404 },
    { data: { member: [{ role: 'invalid' }] }, status: 403 },
    { data: { read: [] }, status: 404 },
    { data: {}, status: 200 },
  ])('maps exact metadata read result to HTTP status $status', async ({ data, status }) => {
    const f = fixture(data);
    const response = await app(f.db).request(path);
    expect(response.status).toBe(status);
    if (status === 200) expect(await response.json()).toEqual({ actor, product });
  });
});

describe('strict product metadata readiness snapshot', () => {
  const expected = {
    expectedMemberId: actor.memberId,
    expectedUserId: actor.userId,
  };
  const writableReadActor = {
    ...readActor,
    permissions: ['products.read', 'products.write'] as Permission[],
  };

  it.each([{ expectedMemberId: productId }, { expectedUserId: productId }])(
    'refuses a different expected actor before opening a snapshot: %p',
    async (change) => {
      const f = fixture();
      await expect(
        readProductMetadataReadiness(
          f.db,
          writableReadActor,
          productId,
          { ...expected, ...change },
          true
        )
      ).rejects.toMatchObject({ kind: 'workspace_not_found' });
      expect(f.transaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    {
      enabled: false,
      permissions: writableReadActor.permissions,
      role: WorkspaceRole.ADMIN,
      version: 8,
      canEditMetadata: false,
    },
    {
      enabled: true,
      permissions: readActor.permissions,
      role: WorkspaceRole.ADMIN,
      version: 8,
      canEditMetadata: false,
    },
    {
      enabled: true,
      permissions: writableReadActor.permissions,
      role: WorkspaceRole.AGENT,
      version: 8,
      canEditMetadata: false,
    },
    {
      enabled: true,
      permissions: writableReadActor.permissions,
      role: WorkspaceRole.ADMIN,
      version: PRODUCT_EDIT_MAX_EXPECTED_VERSION + 1,
      canEditMetadata: false,
    },
    {
      enabled: true,
      permissions: writableReadActor.permissions,
      role: WorkspaceRole.ADMIN,
      version: PRODUCT_EDIT_MAX_EXPECTED_VERSION,
      canEditMetadata: true,
    },
  ])(
    'derives edit readiness from the exact existing policy and representable next CAS revision: %p',
    async ({ enabled, permissions, role, version, canEditMetadata }) => {
      const currentProduct = { ...product, version };
      const f = fixture({ member: [{ role }], read: [currentProduct] });
      await expect(
        readProductMetadataReadiness(
          f.db,
          { ...readActor, permissions },
          productId,
          expected,
          enabled
        )
      ).resolves.toEqual({ actor, product: currentProduct, canEditMetadata });
      expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      expect(predicate(f.memberWhere.mock.calls[0]![0]).params).toEqual([
        actor.workspaceId,
        actor.memberId,
        actor.userId,
        'active',
      ]);
      expect(predicate(f.productWhere.mock.calls[0]![0]).params).toEqual([
        actor.workspaceId,
        productId,
        'active',
      ]);
      expect(f.update).not.toHaveBeenCalled();
    }
  );

  it('normalizes UUID spelling only, never confuses a different actor', async () => {
    const actualMember = 'abcdefab-abcd-4abc-8abc-abcdefabcdef';
    const actualUser = 'fedcbafe-fedc-4fed-8fed-fedcbafedcba';
    const f = fixture();
    await expect(
      readProductMetadataReadiness(
        f.db,
        { ...writableReadActor, memberId: actualMember, actorUserId: actualUser },
        productId,
        { expectedMemberId: actualMember.toUpperCase(), expectedUserId: actualUser.toUpperCase() },
        true
      )
    ).resolves.toEqual({
      actor: { ...actor, memberId: actualMember, userId: actualUser },
      product,
      canEditMetadata: true,
    });
    expect(f.update).not.toHaveBeenCalled();
  });
});

describe('strict readiness HTTP through the actual product routes', () => {
  function app(db: Database, createEnabled = true, metadataEditEnabled?: boolean) {
    return new Hono().route(
      '/',
      createProductRoutes({
        db,
        getSessionUser: async () => ({ id: actor.userId, name: 'Seller', role: 'user' }),
        findMembership: async () => ({ memberId: actor.memberId, role: WorkspaceRole.ADMIN }),
        createProduct: async () => {
          throw new Error('Unexpected create operation');
        },
        adjustStock: async () => {
          throw new Error('Unexpected stock adjustment');
        },
        createEnabled,
        stockAdjustEnabled: false,
        ...(metadataEditEnabled === undefined ? {} : { metadataEditEnabled }),
      })
    );
  }
  const basePath = `/api/workspaces/${actor.workspaceId}/products/${productId}/metadata/edit-readiness`;
  const strictQuery = `?expectedMemberId=${actor.memberId}&expectedUserId=${actor.userId}`;
  it.each([
    { path: basePath, status: 422 },
    { path: basePath + '?expectedMemberId=invalid&expectedUserId=' + actor.userId, status: 422 },
    { path: basePath + strictQuery + '&extra=1', status: 422 },
    { path: basePath.replace(productId, 'invalid') + strictQuery, status: 422 },
    { path: basePath + strictQuery.replace(actor.memberId, productId), status: 404 },
    { path: basePath + strictQuery.replace(actor.userId, productId), status: 404 },
  ])(
    'refuses malformed or mismatched expected scope before DB: $status $path',
    async ({ path, status }) => {
      const f = fixture();
      const response = await app(f.db).request(path);
      expect(response.status).toBe(status);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(f.transaction).not.toHaveBeenCalled();
    }
  );

  it.each([
    { create: false, metadata: false, canEditMetadata: false },
    { create: true, metadata: undefined, canEditMetadata: false },
    { create: true, metadata: false, canEditMetadata: false },
    { create: false, metadata: true, canEditMetadata: false },
    { create: true, metadata: true, canEditMetadata: true },
  ])(
    'advertises only the same conjunction as PATCH and never performs it: %p',
    async ({ create, metadata, canEditMetadata }) => {
      const f = fixture();
      const response = await app(f.db, create, metadata).request(basePath + strictQuery);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).toEqual({ actor, product, canEditMetadata });
      expect(f.update).not.toHaveBeenCalled();
    }
  );

  it.each([
    { data: { member: [] }, status: 404 },
    { data: { member: [{ role: 'invalid' }] }, status: 403 },
    { data: { read: [] }, status: 404 },
  ])(
    'maps current snapshot refusal or absent active product without returning metadata: $status',
    async ({ data, status }) => {
      const f = fixture(data);
      const response = await app(f.db, true, true).request(basePath + strictQuery);
      expect(response.status).toBe(status);
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      expect(await response.json()).not.toHaveProperty('product');
      expect(f.update).not.toHaveBeenCalled();
    }
  );
});
