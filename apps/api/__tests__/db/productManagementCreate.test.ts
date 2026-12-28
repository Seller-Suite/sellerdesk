import { WorkspaceRole } from '@repo/contracts';
import {
  productVariants,
  products,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';

import { createProduct } from '../../src/modules/productManagement/createProduct';
import { ProductRequestError } from '../../src/modules/productManagement/errors';
import {
  denyCatalogWrites,
  interimCatalogWritePolicy,
} from '../../src/modules/productManagement/policy';
import type { CatalogWriteActor } from '../../src/modules/productManagement/types';
import {
  addCatalogMember,
  catalogCounts,
  catalogTenant,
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
  function create(input: unknown, actor: CatalogWriteActor = tenant) {
    return createProduct(db, { actor, input }, interimCatalogWritePolicy);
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
        { actor: other, input: { name: 'B', variants } },
        interimCatalogWritePolicy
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
        createProduct(db, { actor: tenant, input: productBody() }, denyCatalogWrites)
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
});
