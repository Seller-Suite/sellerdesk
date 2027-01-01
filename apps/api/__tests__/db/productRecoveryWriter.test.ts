import { createHash, randomUUID } from 'node:crypto';

import {
  operationRecoveryFingerprintPreimage,
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
  type OperationRecoveryKind,
  type OperationRecoveryToken,
} from '@repo/contracts';
import {
  operationRecoveryReceipts,
  productCreateRequests,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import {
  fenceOperation,
  prepareOperation,
  readOperationStatus,
  type RecoveryActor,
} from '../../src/modules/operationRecovery/service';
import { createProduct } from '../../src/modules/productManagement/createProduct';
import { PRODUCT_CREATE_LOCK_NAMESPACE } from '../../src/modules/productManagement/constants';
import { lockOperationKey } from '../../src/modules/operationRecovery/admission';
import { createRegisteredProduct } from '../../src/modules/productManagement/createRegisteredProduct';
import { ProductRequestError } from '../../src/modules/productManagement/errors';
import { catalogWritePolicy } from '../../src/modules/productManagement/policy';
import { createProductInputSchema } from '../../src/modules/productManagement/schema';
import { hashProductRequest } from '../../src/modules/productManagement/utils';
import {
  addCatalogMember,
  catalogCounts,
  catalogTenant,
  createRequestCount,
} from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

/** Synthetic request bodies only; one with no catalog-v1 suffix, one with it. */
const HISTORICAL = {
  name: 'TEST-ONLY Kurta',
  variants: [{ label: 'M', sku: 'RECOVERY-M', salePriceMinor: 1000, purchasePriceMinor: 400 }],
};
const CATALOG_V1 = {
  name: 'TEST-ONLY Kurta v1',
  variants: [
    {
      options: [{ name: 'Size', value: 'L' }],
      sku: 'RECOVERY-L',
      regularPriceMinor: 1500,
      discount: { kind: 'flat', amountMinor: 100 },
    },
  ],
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Actual PostgreSQL admission (two-int objsubid=2) vs legacy domain (bigint=1) wait. */
async function waitForAdvisory(db: Database, domain: 1 | 2) {
  for (let n = 0; n < 200; n++) {
    const rows = await db.execute<{ waiting: boolean }>(sql`
      select exists (
        select 1 from pg_locks where locktype = 'advisory' and not granted
        and objsubid = ${domain}
        and database = (select oid from pg_database where datname = current_database())
      ) as waiting
    `);
    if (rows[0]?.waiting) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('Expected real advisory lock wait in the disposable database.');
}

describe('receipt-registered product writer on disposable Postgres', () => {
  let test: TestDatabase;
  let db: Database;
  let actor: RecoveryActor;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    actor = {
      ...(await catalogTenant(db, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
  });

  /** The exact canonical hash and the pair a device derives from it. */
  function registration(
    body: unknown,
    forActor = actor,
    kind: OperationRecoveryKind = 'product_create'
  ) {
    const hash = hashProductRequest(
      forActor.workspaceId,
      forActor.memberId,
      createProductInputSchema.parse(body)
    );
    const operationId = randomUUID();
    const token: OperationRecoveryToken = {
      operationId,
      fingerprint: createHash('sha256')
        .update(operationRecoveryFingerprintPreimage(kind, operationId, hash))
        .digest('hex'),
    };
    return { hash, token };
  }

  /** Runs the registered writer for the fixture actor. */
  function write(body: unknown, token: unknown, forActor = actor) {
    return createRegisteredProduct(db, { actor: forActor, input: body, token }, catalogWritePolicy);
  }

  it.each([
    ['historical', HISTORICAL],
    ['catalog-v1', CATALOG_V1],
  ])(
    'writes a %s product once, stores the exact canonical hash and commits the receipt atomically',
    async (_name, body) => {
      const { hash, token } = registration(body);
      await prepareOperation(db, actor, 'product_create', token);
      const created = await write(body, token);
      expect(created.replayed).toBe(false);
      const [record] = await db.select().from(productCreateRequests);
      expect(record).toMatchObject({
        idempotencyKey: token.operationId,
        requestHash: hash,
        productId: created.product.id,
      });
      expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'committed' });
      expect((await catalogCounts(db)).products).toBe(1);
      // The same pair can never write a second product, and nothing is replayed as a new result.
      await expect(write(body, token)).rejects.toMatchObject({ kind: 'unavailable' });
      expect((await catalogCounts(db)).products).toBe(1);
      expect(await createRequestCount(db)).toBe(1);
    }
  );

  it('refuses an unregistered, wrong-fingerprint, other-member or bare-key write and writes nothing', async () => {
    const { token } = registration(HISTORICAL);
    await expect(write(HISTORICAL, token)).rejects.toMatchObject({ kind: 'unavailable' });
    await prepareOperation(db, actor, 'product_create', token);
    const other = registration(CATALOG_V1);
    await expect(
      write(HISTORICAL, { ...token, fingerprint: other.token.fingerprint })
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(write(CATALOG_V1, token)).rejects.toMatchObject({ kind: 'invalid' });
    const foreign = {
      ...(await catalogTenant(db, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    const foreignToken = registration(HISTORICAL, foreign).token;
    await expect(write(HISTORICAL, token, foreign)).rejects.toBeDefined();
    await expect(write(HISTORICAL, foreignToken, foreign)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    const staff = {
      ...actor,
      permissions: permissionsForRole(WorkspaceRole.ADMIN).filter(
        (permission) => permission !== 'products.write'
      ),
    };
    await expect(write(HISTORICAL, token, staff)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      createProduct(
        db,
        { actor, idempotencyKey: token.operationId, input: HISTORICAL },
        catalogWritePolicy,
        { recovery: 'required' }
      )
    ).rejects.toBeInstanceOf(ProductRequestError);
    expect((await catalogCounts(db)).products).toBe(0);
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'pending' });
  });

  it('leaves the receipt pending after a SKU conflict and allows only an authoritative fence', async () => {
    const first = registration(HISTORICAL);
    await prepareOperation(db, actor, 'product_create', first.token);
    await write(HISTORICAL, first.token);
    const duplicateSku = { ...HISTORICAL, name: 'TEST-ONLY Other' };
    const second = registration(duplicateSku);
    await prepareOperation(db, actor, 'product_create', second.token);
    await expect(write(duplicateSku, second.token)).rejects.toMatchObject({
      kind: 'sku_conflict',
    });
    expect(await readOperationStatus(db, actor, second.token)).toMatchObject({
      status: 'pending',
    });
    expect((await catalogCounts(db)).products).toBe(1);
    expect(await fenceOperation(db, actor, second.token)).toMatchObject({
      status: 'definitive_not_committed',
    });
    await expect(write(duplicateSku, second.token)).rejects.toMatchObject({
      kind: 'unavailable',
    });
    expect((await catalogCounts(db)).products).toBe(1);
  });

  function legacy(key: string, forActor = actor, body: unknown = HISTORICAL) {
    return createProduct(
      db,
      { actor: forActor, idempotencyKey: key, input: body },
      catalogWritePolicy,
      {
        legacyKeyMode: 'recovery-aware',
      }
    );
  }

  it('aware legacy refuses pending, definitive-not-committed and committed registered keys including case aliases', async () => {
    const pending = registration(HISTORICAL);
    await expect(
      prepareOperation(db, actor, 'product_create', pending.token)
    ).resolves.toMatchObject({ status: 'pending' });
    for (const key of [pending.token.operationId, pending.token.operationId.toUpperCase()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    }
    await expect(fenceOperation(db, actor, pending.token)).resolves.toMatchObject({
      status: 'definitive_not_committed',
    });
    await expect(legacy(pending.token.operationId.toUpperCase())).rejects.toMatchObject({
      kind: 'idempotency_conflict',
    });
    const committed = registration(CATALOG_V1);
    await prepareOperation(db, actor, 'product_create', committed.token);
    await write(CATALOG_V1, committed.token);
    for (const key of [committed.token.operationId, committed.token.operationId.toUpperCase()]) {
      await expect(legacy(key, actor, CATALOG_V1)).rejects.toMatchObject({
        kind: 'idempotency_conflict',
      });
    }
    expect((await catalogCounts(db)).products).toBe(1);
    expect(await createRequestCount(db)).toBe(1);
  });

  it('aware legacy never exposes registry existence to a forged, absent, removed or demoted actor', async () => {
    const { token } = registration(HISTORICAL);
    await prepareOperation(db, actor, 'product_create', token);
    const other = await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN);
    const deniedActors: RecoveryActor[] = [
      { ...actor, userId: randomUUID() },
      { ...actor, userId: other.userId },
      { ...actor, memberId: other.memberId },
      { ...actor, memberId: randomUUID() },
      { ...actor, workspaceId: randomUUID() },
      { ...actor, workspaceId: 'malformed' },
    ];
    const keys = [
      token.operationId,
      token.operationId.toUpperCase(),
      randomUUID(),
      'historical-key',
    ];
    for (const deniedActor of deniedActors) {
      for (const key of keys)
        await expect(legacy(key, deniedActor)).rejects.toMatchObject({ kind: 'forbidden' });
    }
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.AGENT })
      .where(eq(workspaceMembers.id, actor.memberId));
    for (const key of keys) await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
    await db
      .update(workspaceMembers)
      .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
      .where(eq(workspaceMembers.id, actor.memberId));
    for (const key of keys) await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
    // Restore the actual member, then independently revoke the injected catalog policy and workspace.
    await db
      .update(workspaceMembers)
      .set({ removedAt: null })
      .where(eq(workspaceMembers.id, actor.memberId));
    for (const key of keys)
      await expect(
        createProduct(db, { actor, idempotencyKey: key, input: HISTORICAL }, () => false, {
          legacyKeyMode: 'recovery-aware',
        })
      ).rejects.toMatchObject({ kind: 'forbidden' });
    await db
      .update(workspaces)
      .set({ status: WorkspaceStatus.DELETING })
      .where(eq(workspaces.id, actor.workspaceId));
    for (const key of keys) await expect(legacy(key)).rejects.toMatchObject({ kind: 'forbidden' });
    expect((await catalogCounts(db)).products).toBe(0);
    expect(await createRequestCount(db)).toBe(0);
    expect((await db.select().from(operationRecoveryReceipts)).map((r) => r.status)).toEqual([
      'pending',
    ]);
  });

  it('aware legacy discriminates neither registered kind nor registering member and never takes its old replay path', async () => {
    const secondActor = {
      ...(await addCatalogMember(db, actor.workspaceId, WorkspaceRole.ADMIN)),
      permissions: permissionsForRole(WorkspaceRole.ADMIN),
    };
    const other = registration(HISTORICAL, secondActor, 'stock_adjustment');
    await expect(
      prepareOperation(db, secondActor, 'stock_adjustment', other.token)
    ).resolves.toMatchObject({ status: 'pending' });
    for (const key of [other.token.operationId, other.token.operationId.toUpperCase()]) {
      await expect(legacy(key)).rejects.toMatchObject({ kind: 'idempotency_conflict' });
    }
    // A different kind/fingerprint never grants a registered Product dispatch either.
    const validProductHash = hashProductRequest(
      actor.workspaceId,
      actor.memberId,
      createProductInputSchema.parse(HISTORICAL)
    );
    const productToken = {
      ...other.token,
      fingerprint: createHash('sha256')
        .update(
          operationRecoveryFingerprintPreimage(
            'product_create',
            other.token.operationId,
            validProductHash
          )
        )
        .digest('hex'),
    };
    await expect(write(HISTORICAL, productToken)).rejects.toMatchObject({ kind: 'unavailable' });
    expect((await catalogCounts(db)).products).toBe(0);
    expect(await createRequestCount(db)).toBe(0);
  });

  it('aware legacy keeps ordinary non-recovery IDs, exact case and idempotent replay behavior', async () => {
    const first = await legacy('historical-product-key');
    expect(first.replayed).toBe(false);
    const replay = await legacy('historical-product-key');
    expect(replay).toMatchObject({ replayed: true, product: { id: first.product.id } });
    expect(await createRequestCount(db)).toBe(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
    const id = randomUUID().toUpperCase();
    const another = await legacy(id, actor, CATALOG_V1);
    expect(another.replayed).toBe(false);
    expect((await db.select().from(productCreateRequests)).map((r) => r.idempotencyKey)).toContain(
      id
    );
  });

  it('actual aware Product legacy writer holds common lock before blocked old domain lock; registration loses after commit', async () => {
    const { token } = registration(HISTORICAL);
    const key = token.operationId.toUpperCase();
    const entered = deferred();
    const release = deferred();
    const old = db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${PRODUCT_CREATE_LOCK_NAMESPACE}:${actor.workspaceId.toLowerCase()}:${key}`}, 0))`
      );
      entered.resolve();
      await release.promise;
    });
    let writer: ReturnType<typeof legacy> | undefined;
    let preparing: ReturnType<typeof prepareOperation> | undefined;
    try {
      await Promise.race([entered.promise, old]);
      writer = legacy(key);
      await waitForAdvisory(db, 1);
      preparing = prepareOperation(db, actor, 'product_create', token);
      await waitForAdvisory(db, 2);
      expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
      expect(await readOperationStatus(db, actor, token)).toEqual({ ...token, status: 'unknown' });
    } finally {
      release.resolve();
      await Promise.allSettled([old, writer, preparing]);
    }
    expect(await writer).toMatchObject({ replayed: false });
    expect(await preparing).toEqual({ ...token, status: 'unknown' });
    expect(await createRequestCount(db)).toBe(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
    expect((await db.select().from(productCreateRequests))[0]?.idempotencyKey).toBe(key);
  });

  it('actual registered Product writer holds common lock before old domain lock; aware bare write waits then refuses', async () => {
    const { token } = registration(HISTORICAL);
    await prepareOperation(db, actor, 'product_create', token);
    const entered = deferred();
    const release = deferred();
    const old = db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${PRODUCT_CREATE_LOCK_NAMESPACE}:${actor.workspaceId.toLowerCase()}:${token.operationId}`}, 0))`
      );
      entered.resolve();
      await release.promise;
    });
    let registered: ReturnType<typeof write> | undefined;
    let direct: Promise<unknown> | undefined;
    try {
      await Promise.race([entered.promise, old]);
      registered = write(HISTORICAL, token);
      await waitForAdvisory(db, 1);
      direct = legacy(token.operationId.toUpperCase()).then(
        (value) => ({ unexpected: value }),
        (error: unknown) => error
      );
      await waitForAdvisory(db, 2);
      expect(await fenceOperation(db, actor, token)).toEqual({ ...token, status: 'unknown' });
    } finally {
      release.resolve();
      await Promise.allSettled([old, registered, direct]);
    }
    expect(await registered).toMatchObject({ replayed: false });
    expect(await direct).toMatchObject({ kind: 'idempotency_conflict' });
    expect(await readOperationStatus(db, actor, token)).toMatchObject({ status: 'committed' });
    expect((await catalogCounts(db)).products).toBe(1);
    expect(await createRequestCount(db)).toBe(1);
  });

  it('default disabled legacy writer does not wait for common admission and still replays its original key', async () => {
    const { token } = registration(HISTORICAL);
    const entered = deferred();
    const release = deferred();
    const held = db.transaction(async (tx) => {
      await lockOperationKey(tx, actor.workspaceId, token.operationId, 'wait');
      entered.resolve();
      await release.promise;
    });
    let pending: Promise<unknown> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([entered.promise, held]);
      const request = { actor, idempotencyKey: token.operationId, input: HISTORICAL };
      const writeAndReplay = async () => {
        const first = await createProduct(db, request, catalogWritePolicy);
        expect(first.replayed).toBe(false);
        await expect(createProduct(db, request, catalogWritePolicy)).resolves.toMatchObject({
          replayed: true,
          product: { id: first.product.id },
        });
      };
      pending = writeAndReplay();
      await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Disabled legacy unexpectedly waited for common admission.')),
            2000
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
      release.resolve();
      await Promise.allSettled([held, pending]);
    }
    expect((await catalogCounts(db)).products).toBe(1);
    expect(await db.select().from(operationRecoveryReceipts)).toEqual([]);
  });

  it('never fences a committed receipt into not-committed', async () => {
    const { token } = registration(CATALOG_V1);
    await prepareOperation(db, actor, 'product_create', token);
    await write(CATALOG_V1, token);
    expect(await fenceOperation(db, actor, token)).toMatchObject({ status: 'committed' });
    const [receipt] = await db.select().from(operationRecoveryReceipts);
    expect(receipt?.status).toBe('committed');
  });
});
