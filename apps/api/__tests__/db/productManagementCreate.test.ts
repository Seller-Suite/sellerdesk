import { WorkspaceRole } from '@repo/contracts';
import {
  productCreateRequests,
  productVariants,
  products,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { createProduct } from '../../src/modules/productManagement/createProduct';
import { ProductRequestError } from '../../src/modules/productManagement/errors';
import { denyCatalogWrites, catalogWritePolicy } from '../../src/modules/productManagement/policy';
import type { CatalogWriteActor } from '../../src/modules/productManagement/types';
import {
  addCatalogMember,
  catalogCounts,
  catalogTenant,
  createRequestCount,
  productBody,
  type CatalogActor,
} from '../utils/productFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

const ZERO_COUNTS = { products: 0, variants: 0, stockMovements: 0, orders: 0, auditEvents: 0 };

/** Awaits a promise that must reject with a ProductRequestError and returns it. */
async function refusal(promise: Promise<unknown>): Promise<ProductRequestError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProductRequestError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the create to be refused');
}

describe('product creation (real Postgres)', () => {
  let test: TestDatabase;
  let db: Database;
  let tenant: CatalogActor;
  let other: CatalogActor;

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.db;
  });
  afterAll(async () => {
    await test?.dispose();
  });
  beforeEach(async () => {
    await test.truncateAll();
    tenant = await catalogTenant(db, WorkspaceRole.ADMIN);
    other = await catalogTenant(db, WorkspaceRole.OWNER);
  });

  /** Creates a product for an actor under the proposed owner/admin policy. */
  function create(
    input: unknown,
    actor: CatalogWriteActor = tenant,
    idempotencyKey: string = crypto.randomUUID()
  ) {
    return createProduct(db, { actor, idempotencyKey, input }, catalogWritePolicy);
  }

  describe('success', () => {
    it.each([WorkspaceRole.OWNER, WorkspaceRole.ADMIN])(
      'lets a %s create a product with its variants in request order',
      async (role) => {
        const actor = await addCatalogMember(db, tenant.workspaceId, role);
        const input = productBody();
        const { product } = await create(input, actor);

        expect(product).toMatchObject({
          name: 'Cotton kurta',
          description: 'Hand-block printed',
          category: 'Apparel',
          status: 'active',
          currency: 'INR',
          version: 1,
        });
        expect(product.variants.map((variant) => variant.label)).toEqual(['M / Blue', 'L / Blue']);
        expect(product.variants.map((variant) => variant.salePriceMinor)).toEqual([129900, 139900]);
        expect(product.variants.every((variant) => variant.productId === product.id)).toBe(true);

        const stored = await db.select().from(productVariants);
        expect(stored).toHaveLength(2);
        expect(stored.every((row) => row.workspaceId === tenant.workspaceId)).toBe(true);
        expect(stored.find((row) => row.label === 'M / Blue')?.purchasePriceMinor).toBe(70000);
        expect(stored.find((row) => row.label === 'L / Blue')?.purchasePriceMinor).toBeNull();
      }
    );

    it('starts every variant active with zero stock and writes no ledger, order or audit rows', async () => {
      const { product } = await create(productBody());
      expect(product.variants.every((variant) => variant.status === 'active')).toBe(true);
      expect(product.variants.map((variant) => variant.stock)).toEqual([
        { onHand: 0, reserved: 0, available: 0 },
        { onHand: 0, reserved: 0, available: 0 },
      ]);
      const stored = await db.select().from(productVariants);
      expect(stored.every((row) => row.onHand === 0 && row.reserved === 0)).toBe(true);
      expect(await catalogCounts(db)).toEqual({
        ...ZERO_COUNTS,
        products: 1,
        variants: 2,
      });
    });

    it('never exposes the cost price or the workspace id', async () => {
      const { product } = await create(productBody());
      const serialized = JSON.stringify(product);
      expect(serialized).not.toContain('purchasePrice');
      expect(serialized).not.toContain('70000');
      expect(serialized).not.toContain(tenant.workspaceId);
    });

    it('creates a simple product with one unlabeled variant and no SKU, repeatedly', async () => {
      const input = { name: 'Gift wrap', variants: [{ salePriceMinor: 2000 }] };
      const first = await create(input);
      const second = await create(input);
      expect(first.product.id).not.toBe(second.product.id);
      expect(first.product.variants[0]).toMatchObject({
        sku: null,
        label: null,
        taxBasisPoints: 0,
      });
    });

    it('allows the same SKU in different workspaces', async () => {
      const variants = [{ sku: 'SHARED-1', salePriceMinor: 100 }];
      await create({ name: 'A', variants });
      await createProduct(
        db,
        { actor: other, idempotencyKey: crypto.randomUUID(), input: { name: 'B', variants } },
        catalogWritePolicy
      );
      expect((await catalogCounts(db)).variants).toBe(2);
    });
  });

  describe('validation', () => {
    it.each([
      ['workspaceId', { workspaceId: 'x' }],
      ['currency', { currency: 'USD' }],
      ['status', { status: 'archived' }],
      ['onHand', { onHand: 50 }],
    ])('rejects a client-sent %s and saves nothing', async (_label, extra) => {
      const error = await refusal(create(productBody(extra)));
      expect(error.kind).toBe('validation_failed');
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('rejects client-sent stock on a variant and saves nothing', async () => {
      const input = productBody({ variants: [{ salePriceMinor: 1, onHand: 99 }] });
      const error = await refusal(create(input));
      expect(error.fields).toHaveProperty(['variants.0']);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('rejects float and negative prices with field paths', async () => {
      const error = await refusal(
        create({
          name: 'X',
          variants: [
            { label: 'a', salePriceMinor: 10.5 },
            { label: 'b', salePriceMinor: -1 },
          ],
        })
      );
      expect(Object.keys(error.fields ?? {}).sort()).toEqual([
        'variants.0.salePriceMinor',
        'variants.1.salePriceMinor',
      ]);
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('rejects a duplicate SKU inside one request before touching the database', async () => {
      const error = await refusal(
        create({
          name: 'X',
          variants: [
            { label: 'a', sku: 'DUP', salePriceMinor: 1 },
            { label: 'b', sku: 'DUP', salePriceMinor: 1 },
          ],
        })
      );
      expect(error.kind).toBe('validation_failed');
      expect(error.fields).toEqual({ 'variants.1.sku': expect.any(String) });
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('refuses a workspace whose currency is not supported, and saves nothing', async () => {
      await db
        .update(workspaces)
        .set({ currency: 'USD' })
        .where(eq(workspaces.id, tenant.workspaceId));
      const error = await refusal(create(productBody()));
      expect(error.kind).toBe('validation_failed');
      expect(error.fields).toHaveProperty('currency');
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });
  });

  describe('authorization and tenancy', () => {
    it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
      'refuses a %s with no side effects',
      async (role) => {
        const actor = await addCatalogMember(db, tenant.workspaceId, role);
        const error = await refusal(create(productBody(), actor));
        expect(error.kind).toBe('forbidden');
        expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
      }
    );

    it('refuses everyone under the deny-all policy', async () => {
      const error = await refusal(
        createProduct(
          db,
          { actor: tenant, idempotencyKey: crypto.randomUUID(), input: productBody() },
          denyCatalogWrites
        )
      );
      expect(error.kind).toBe('forbidden');
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('answers forbidden, not validation, to an unauthorized caller sending a bad body', async () => {
      const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
      const error = await refusal(create({ name: '' }, agent));
      expect(error.kind).toBe('forbidden');
      expect(error.fields).toBeUndefined();
    });

    it('refuses a member who has been removed', async () => {
      await db
        .update(workspaceMembers)
        .set({ removedAt: new Date() })
        .where(eq(workspaceMembers.id, tenant.memberId));
      const error = await refusal(create(productBody()));
      expect(error.kind).toBe('forbidden');
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('refuses a workspace that is being deleted', async () => {
      await db
        .update(workspaces)
        .set({ status: 'deleting' })
        .where(eq(workspaces.id, tenant.workspaceId));
      const error = await refusal(create(productBody()));
      expect(error.kind).toBe('forbidden');
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('refuses a member id from another workspace, in either direction', async () => {
      const crossed = [
        { ...tenant, workspaceId: other.workspaceId },
        { ...other, workspaceId: tenant.workspaceId },
        { ...tenant, userId: other.userId },
      ];
      for (const actor of crossed) {
        const error = await refusal(create(productBody(), actor));
        expect(error.kind).toBe('forbidden');
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('refuses malformed or unknown actor ids', async () => {
      const actors: CatalogWriteActor[] = [
        { ...tenant, workspaceId: 'nope' },
        { ...tenant, memberId: '' },
        { ...tenant, userId: 'nope' },
        {
          workspaceId: crypto.randomUUID(),
          memberId: crypto.randomUUID(),
          userId: crypto.randomUUID(),
        },
      ];
      for (const actor of actors) {
        expect((await refusal(create(productBody(), actor))).kind).toBe('forbidden');
      }
      expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
    });

    it('writes only into the actor workspace and leaves other workspaces empty', async () => {
      await create(productBody());
      const rows = await db.select({ workspaceId: products.workspaceId }).from(products);
      expect(rows).toEqual([{ workspaceId: tenant.workspaceId }]);
      const variantRows = await db
        .select({ workspaceId: productVariants.workspaceId })
        .from(productVariants);
      expect(variantRows.every((row) => row.workspaceId === tenant.workspaceId)).toBe(true);
    });
  });

  describe('SKU conflicts and atomicity', () => {
    it('refuses an existing SKU with the offending field and saves nothing new', async () => {
      const taken = 'TAKEN-' + crypto.randomUUID().slice(0, 8);
      await create({ name: 'First', variants: [{ sku: taken, salePriceMinor: 1 }] });
      const before = await catalogCounts(db);

      const error = await refusal(
        create({
          name: 'Second',
          variants: [
            { label: 'a', sku: 'FRESH-1', salePriceMinor: 1 },
            { label: 'b', sku: 'FRESH-2', salePriceMinor: 1 },
            { label: 'c', sku: taken, salePriceMinor: 1 },
          ],
        })
      );
      expect(error.kind).toBe('sku_conflict');
      expect(error.fields).toEqual({ 'variants.2.sku': expect.any(String) });
      expect(await catalogCounts(db)).toEqual(before);
    });

    it('rolls the product back when a later write fails', async () => {
      // A test-only trigger in this disposable database fails the second variant; it is dropped afterwards.
      await db.execute(sql`
        create function public.reject_boom() returns trigger language plpgsql as $$
        begin
          if new.sku = 'BOOM' then raise exception 'synthetic failure'; end if;
          return new;
        end $$`);
      await db.execute(sql`
        create trigger reject_boom before insert on product_variants
        for each row execute function public.reject_boom()`);
      try {
        await expect(
          create({
            name: 'Doomed',
            variants: [
              { label: 'a', sku: 'OK-1', salePriceMinor: 1 },
              { label: 'b', sku: 'BOOM', salePriceMinor: 1 },
            ],
          })
        ).rejects.toThrow();
        expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
      } finally {
        await db.execute(sql`drop trigger reject_boom on product_variants`);
        await db.execute(sql`drop function public.reject_boom()`);
      }
    });

    it('turns a unique-index loss to a concurrent create into a conflict and rolls back', async () => {
      const sku = 'RACE-' + crypto.randomUUID().slice(0, 8);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let holderInserted: () => void = () => undefined;
      const inserted = new Promise<void>((resolve) => {
        holderInserted = resolve;
      });

      // An open transaction holds the SKU uncommitted, so the pre-check cannot see it.
      const holder = db.transaction(async (tx) => {
        const [product] = await tx
          .insert(products)
          .values({ workspaceId: tenant.workspaceId, name: 'Holder' })
          .returning();
        await tx.insert(productVariants).values({
          workspaceId: tenant.workspaceId,
          productId: product!.id,
          sku,
          salePriceMinor: 1,
        });
        holderInserted();
        await gate;
      });
      await inserted;

      const loser = refusal(
        create({ name: 'Loser', variants: [{ label: 'a', sku, salePriceMinor: 1 }] })
      );
      // Wait until the loser is blocked on the unique index, then let the holder commit.
      let sawLockWait = false;
      for (let attempt = 0; attempt < 100 && !sawLockWait; attempt += 1) {
        const [waiting] = await db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`
        );
        sawLockWait = waiting!.waiting > 0;
        if (!sawLockWait) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      release();
      // The loser must really have been blocked on the unique index, not merely passed the pre-check.
      expect(sawLockWait).toBe(true);
      await holder;

      const error = await loser;
      expect(error.kind).toBe('sku_conflict');
      expect(error.fields).toEqual({ 'variants.0.sku': expect.any(String) });
      const names = await db.select({ name: products.name }).from(products);
      expect(names).toEqual([{ name: 'Holder' }]);
      expect((await catalogCounts(db)).variants).toBe(1);
    });

    it('lets exactly one of several parallel creates with the same SKU win', async () => {
      const sku = 'PAR-' + crypto.randomUUID().slice(0, 8);
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          create({ name: `Racer ${index}`, variants: [{ label: 'a', sku, salePriceMinor: 1 }] })
        )
      );
      const winners = results.filter((result) => result.status === 'fulfilled');
      const losers = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      );
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(5);
      for (const loser of losers) {
        expect(loser.reason).toBeInstanceOf(ProductRequestError);
        expect((loser.reason as ProductRequestError).kind).toBe('sku_conflict');
      }
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('lets parallel creates with different SKUs all succeed', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, index) =>
          create({ name: `P${index}`, variants: [{ sku: `DIFF-${index}`, salePriceMinor: 1 }] })
        )
      );
      expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 5, variants: 5 });
    });
  });

  describe('idempotency', () => {
    const SKU_LESS = { name: 'Gift wrap', variants: [{ salePriceMinor: 2000 }] };

    it('replays an exact SKU-less request with the same product and writes nothing more', async () => {
      const first = await create(SKU_LESS, tenant, 'gift-1');
      const second = await create(SKU_LESS, tenant, 'gift-1');
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.product).toEqual(first.product);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
      expect(await createRequestCount(db)).toBe(1);
      const [variant] = await db.select().from(productVariants);
      expect(variant).toMatchObject({ onHand: 0, reserved: 0 });
    });

    it('replays a multi-variant product in request order, equal to the original response', async () => {
      const input = {
        name: 'Kurta',
        variants: [
          { label: 'XL', salePriceMinor: 3 },
          { label: 'S', salePriceMinor: 1 },
          { label: 'M', salePriceMinor: 2 },
          { label: 'L', salePriceMinor: 4 },
        ],
      };
      const first = await create(input, tenant, 'order-1');
      const replay = await create(input, tenant, 'order-1');
      expect(first.product.variants.map((variant) => variant.label)).toEqual(['XL', 'S', 'M', 'L']);
      expect(replay.product).toEqual(first.product);
    });

    it('treats equivalent bodies as one request however the JSON was keyed or spaced', async () => {
      const first = await create(
        { name: '  Gift wrap ', variants: [{ salePriceMinor: 2000, taxBasisPoints: 0 }] },
        tenant,
        'canon-1'
      );
      const second = await create(
        { variants: [{ taxBasisPoints: 0, salePriceMinor: 2000 }], name: 'Gift wrap' },
        tenant,
        'canon-1'
      );
      expect(second.replayed).toBe(true);
      expect(second.product.id).toBe(first.product.id);
    });

    it('replays a request whose variants carry SKUs instead of reporting a SKU conflict', async () => {
      const input = productBody();
      const first = await create(input, tenant, 'sku-1');
      const replay = await create(input, tenant, 'sku-1');
      expect(replay.replayed).toBe(true);
      expect(replay.product).toEqual(first.product);
      const error = await refusal(create(input, tenant, 'sku-2'));
      expect(error.kind).toBe('sku_conflict');
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 2 });
      expect(await createRequestCount(db)).toBe(1);
    });

    it('refuses the same key with a different body as idempotency_conflict, saving nothing', async () => {
      await create(SKU_LESS, tenant, 'gift-1');
      const changes = [
        { ...SKU_LESS, name: 'Gift bag' },
        { ...SKU_LESS, description: 'Paper' },
        { ...SKU_LESS, category: 'Packaging' },
        { name: 'Gift wrap', variants: [{ salePriceMinor: 2001 }] },
        { name: 'Gift wrap', variants: [{ salePriceMinor: 2000, purchasePriceMinor: 5 }] },
        { name: 'Gift wrap', variants: [{ salePriceMinor: 2000, taxBasisPoints: 500 }] },
        { name: 'Gift wrap', variants: [{ salePriceMinor: 2000, label: 'Plain' }] },
        { name: 'Gift wrap', variants: [{ salePriceMinor: 2000, sku: 'GW-1' }] },
      ];
      for (const changed of changes) {
        expect((await refusal(create(changed, tenant, 'gift-1'))).kind).toBe(
          'idempotency_conflict'
        );
      }
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
      expect(await createRequestCount(db)).toBe(1);
    });

    it('treats the key as case-sensitive and the same key in another workspace as a different request', async () => {
      const first = await create(SKU_LESS, tenant, 'Gift-1');
      const lower = await create(SKU_LESS, tenant, 'gift-1');
      const elsewhere = await create(SKU_LESS, other, 'Gift-1');
      expect(new Set([first, lower, elsewhere].map((result) => result.product.id)).size).toBe(3);
      expect([first, lower, elsewhere].every((result) => !result.replayed)).toBe(true);
      expect(await createRequestCount(db)).toBe(3);
    });

    it('refuses another member of the same workspace replaying the key, even with the same body', async () => {
      await create(SKU_LESS, tenant, 'gift-1');
      const owner = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.OWNER);
      expect((await refusal(create(SKU_LESS, owner, 'gift-1'))).kind).toBe('idempotency_conflict');
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('never lets another workspace replay or read this workspace key', async () => {
      const first = await create(SKU_LESS, tenant, 'gift-1');
      const foreign = await create(SKU_LESS, other, 'gift-1');
      expect(foreign.replayed).toBe(false);
      expect(foreign.product.id).not.toBe(first.product.id);
      const crossed = { ...other, workspaceId: tenant.workspaceId };
      expect((await refusal(create(SKU_LESS, crossed, 'gift-1'))).kind).toBe('forbidden');
    });

    it('authorizes the stored member and role before any replay, so a removed or demoted actor gets nothing back', async () => {
      const admin = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
      await create(SKU_LESS, admin, 'gift-1');
      const before = await catalogCounts(db);

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.AGENT })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await refusal(create(SKU_LESS, admin, 'gift-1'))).kind).toBe('forbidden');
      expect((await refusal(create({ name: 'Other' }, admin, 'gift-1'))).kind).toBe('forbidden');

      await db
        .update(workspaceMembers)
        .set({ role: WorkspaceRole.ADMIN, removedAt: new Date() })
        .where(eq(workspaceMembers.id, admin.memberId));
      expect((await refusal(create(SKU_LESS, admin, 'gift-1'))).kind).toBe('forbidden');

      await db
        .update(workspaceMembers)
        .set({ removedAt: null })
        .where(eq(workspaceMembers.id, admin.memberId));
      await db
        .update(workspaces)
        .set({ status: 'deleting' })
        .where(eq(workspaces.id, tenant.workspaceId));
      expect((await refusal(create(SKU_LESS, admin, 'gift-1'))).kind).toBe('forbidden');
      expect(await catalogCounts(db)).toEqual(before);
      expect(await createRequestCount(db)).toBe(1);
    });

    it('is forbidden, not a key error, for an unauthorized caller with a malformed key', async () => {
      const agent = await addCatalogMember(db, tenant.workspaceId, WorkspaceRole.AGENT);
      expect((await refusal(create(SKU_LESS, agent, ''))).kind).toBe('forbidden');
    });

    it.each(['', ' ', 'two words', 'k'.repeat(129), 'clé'])(
      'refuses the malformed key %j and writes nothing',
      async (key) => {
        const error = await refusal(create(SKU_LESS, tenant, key));
        expect(error.kind).toBe('validation_failed');
        expect(error.fields).toHaveProperty(['Idempotency-Key']);
        expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
        expect(await createRequestCount(db)).toBe(0);
      }
    );

    it('accepts a key of exactly 128 printable characters', async () => {
      const result = await create(SKU_LESS, tenant, 'z'.repeat(128));
      expect(result.replayed).toBe(false);
    });

    it('creates exactly one product when many identical SKU-less requests race on one key', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => create(SKU_LESS, tenant, 'race-1'))
      );
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.product.id)).size).toBe(1);
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
      expect(await createRequestCount(db)).toBe(1);
    });

    it('lets one racing body win a key and refuses the others as idempotency_conflict', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          create(
            { name: `Racer ${index % 3}`, variants: [{ salePriceMinor: 5 }] },
            tenant,
            'race-2'
          )
        )
      );
      expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as ProductRequestError).kind).toBe('idempotency_conflict');
        }
      }
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
      expect(await createRequestCount(db)).toBe(1);
    });

    it('keeps independent keys independent under concurrency', async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, index) => create(SKU_LESS, tenant, `many-${index}`))
      );
      expect(new Set(results.map((result) => result.product.id)).size).toBe(6);
      expect(await createRequestCount(db)).toBe(6);
    });

    it('does not record or burn a key when the write rolls back, so a retry can still create', async () => {
      await db.execute(sql`
        create function public.reject_boom() returns trigger language plpgsql as $$
        begin
          if new.sku = 'BOOM' then raise exception 'synthetic failure'; end if;
          return new;
        end $$`);
      await db.execute(sql`
        create trigger reject_boom before insert on product_variants
        for each row execute function public.reject_boom()`);
      const input = {
        name: 'Doomed',
        variants: [
          { label: 'a', sku: 'OK-1', salePriceMinor: 1 },
          { label: 'b', sku: 'BOOM', salePriceMinor: 1 },
        ],
      };
      try {
        await expect(create(input, tenant, 'boom-1')).rejects.toThrow();
        expect(await catalogCounts(db)).toEqual(ZERO_COUNTS);
        expect(await createRequestCount(db)).toBe(0);
      } finally {
        await db.execute(sql`drop trigger reject_boom on product_variants`);
        await db.execute(sql`drop function public.reject_boom()`);
      }
      const retried = await create(input, tenant, 'boom-1');
      expect(retried.replayed).toBe(false);
      expect(await createRequestCount(db)).toBe(1);
    });

    it('does not record a key for a request refused with a SKU conflict', async () => {
      await create({ name: 'First', variants: [{ sku: 'TAKEN', salePriceMinor: 1 }] });
      const body = { name: 'Second', variants: [{ sku: 'TAKEN', salePriceMinor: 1 }] };
      expect((await refusal(create(body, tenant, 'sku-key'))).kind).toBe('sku_conflict');
      expect(await createRequestCount(db)).toBe(1);
      expect((await refusal(create(body, tenant, 'sku-key'))).kind).toBe('sku_conflict');
    });

    it('persists only the key, a hash, the product id and a timestamp, with no body or member data', async () => {
      const result = await create(
        {
          name: 'Sensitive Name 9f3',
          description: 'Private words',
          variants: [{ salePriceMinor: 7 }],
        },
        tenant,
        'min-1'
      );
      const rows = await db.select().from(productCreateRequests);
      expect(rows).toEqual([
        {
          workspaceId: tenant.workspaceId,
          idempotencyKey: 'min-1',
          requestHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          productId: result.product.id,
          createdAt: expect.any(Date),
        },
      ]);
      const serialized = JSON.stringify(rows);
      expect(serialized).not.toContain('Sensitive');
      expect(serialized).not.toContain('Private');
      expect(serialized).not.toContain(tenant.memberId);
      expect(serialized).not.toContain(tenant.userId);
    });

    it('writes no stock movement, order or audit row on create or on replay', async () => {
      await create(SKU_LESS, tenant, 'gift-1');
      await create(SKU_LESS, tenant, 'gift-1');
      expect(await catalogCounts(db)).toEqual({ ...ZERO_COUNTS, products: 1, variants: 1 });
    });

    it('enforces the record constraints in the database itself', async () => {
      const first = await create(SKU_LESS, tenant, 'gift-1');
      const second = await create(SKU_LESS, other, 'gift-9');
      const base = {
        workspaceId: tenant.workspaceId,
        idempotencyKey: 'direct-1',
        requestHash: 'a'.repeat(64),
        productId: first.product.id,
      };
      const attempts = [
        { ...base },
        { ...base, productId: second.product.id },
        { ...base, idempotencyKey: 'gift-1', productId: second.product.id },
        { ...base, idempotencyKey: 'bad key' },
        { ...base, idempotencyKey: 'x'.repeat(129) },
        { ...base, idempotencyKey: 'other-1', requestHash: 'not-a-hash' },
        { ...base, idempotencyKey: 'other-2', requestHash: 'A'.repeat(64) },
      ];
      for (const values of attempts) {
        await expect(db.insert(productCreateRequests).values(values)).rejects.toThrow();
      }
      expect(await createRequestCount(db)).toBe(2);
    });
  });
});
