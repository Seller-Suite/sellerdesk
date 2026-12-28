import crypto from 'node:crypto';

import { WorkspaceRole } from '@repo/contracts';
import { productVariants, products } from '@repo/database';

import { createProduct } from '../../../src/modules/productManagement/createProduct';
import { ProductRequestError } from '../../../src/modules/productManagement/errors';
import {
  denyCatalogWrites,
  interimCatalogWritePolicy,
} from '../../../src/modules/productManagement/policy';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const ACTOR = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
  userId: '33333333-3333-4333-8333-333333333333',
};
const NOW = new Date('2026-01-02T03:04:05.678Z');
const MEMBER = [{ role: WorkspaceRole.ADMIN, currency: 'INR' }];
const PRODUCT_ROW = {
  id: '44444444-4444-4444-8444-444444444444',
  workspaceId: ACTOR.workspaceId,
  name: 'Kurta',
  description: null,
  category: null,
  status: 'active',
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};
const INPUT = {
  name: 'Kurta',
  variants: [{ label: 'M', sku: 'SKU-M', salePriceMinor: 1000, purchasePriceMinor: 400 }],
};

/** Builds the stored variant rows the fake insert returns, echoing the ids the service generated. */
function echoVariants(values: { id: string }[]) {
  return values.map((value) => ({
    ...value,
    productId: PRODUCT_ROW.id,
    workspaceId: ACTOR.workspaceId,
    sku: 'SKU-M',
    label: 'M',
    salePriceMinor: 1000,
    purchasePriceMinor: 400,
    taxBasisPoints: 0,
    status: 'active',
    onHand: 0,
    reserved: 0,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
  }));
}

/** Runs a create that must be refused and returns the refusal. */
async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProductRequestError);
    return error as ProductRequestError;
  }
  throw new Error('expected the create to be refused');
}

describe('createProduct (database-free)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('refuses a malformed actor without touching the database', async () => {
    const { db, calls } = createFakeDatabase([]);
    const error = await refusal(
      createProduct(
        db,
        { actor: { ...ACTOR, userId: 'nope' }, input: INPUT },
        interimCatalogWritePolicy
      )
    );
    expect(error.kind).toBe('forbidden');
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it.each([
    ['no active membership', [[]], interimCatalogWritePolicy],
    ['a role the policy denies', [MEMBER], denyCatalogWrites],
    [
      'a role without the permission',
      [[{ role: WorkspaceRole.AGENT, currency: 'INR' }]],
      interimCatalogWritePolicy,
    ],
    ['an unknown stored role', [[{ role: 'superuser', currency: 'INR' }]], () => true],
  ])('is forbidden with %s, before any write', async (_label, queue, policy) => {
    const { db, calls } = createFakeDatabase(queue);
    const error = await refusal(createProduct(db, { actor: ACTOR, input: INPUT }, policy));
    expect(error.kind).toBe('forbidden');
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('reports a field-level validation error and writes nothing', async () => {
    const { db, calls } = createFakeDatabase([MEMBER]);
    const error = await refusal(
      createProduct(
        db,
        { actor: ACTOR, input: { name: '', variants: [] } },
        interimCatalogWritePolicy
      )
    );
    expect(error.kind).toBe('validation_failed');
    expect(Object.keys(error.fields ?? {}).sort()).toEqual(['name', 'variants']);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('refuses a workspace currency the launch allowlist does not support', async () => {
    const { db, calls } = createFakeDatabase([[{ role: WorkspaceRole.OWNER, currency: 'USD' }]]);
    const error = await refusal(
      createProduct(db, { actor: ACTOR, input: INPUT }, interimCatalogWritePolicy)
    );
    expect(error.fields).toHaveProperty('currency');
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('reports an already-used SKU by field and writes nothing', async () => {
    const { db, calls } = createFakeDatabase([MEMBER, [{ sku: 'SKU-M' }]]);
    const error = await refusal(
      createProduct(db, { actor: ACTOR, input: INPUT }, interimCatalogWritePolicy)
    );
    expect(error.kind).toBe('sku_conflict');
    expect(error.fields).toEqual({ 'variants.0.sku': expect.any(String) });
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });

  it('writes the product and variants with workspace, zero stock and active status, and projects safely', async () => {
    const variantId = '55555555-5555-4555-8555-555555555555';
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(variantId);
    const { db, calls } = createFakeDatabase([
      MEMBER,
      [],
      [PRODUCT_ROW],
      echoVariants([{ id: variantId }]),
    ]);

    const { product } = await createProduct(
      db,
      { actor: ACTOR, input: INPUT },
      interimCatalogWritePolicy
    );

    expect(argsOf(calls, 'insert')).toEqual([[products], [productVariants]]);
    const written = calls.filter((call) => call.method === 'values').map((call) => call.args[0]);
    expect(written[0]).toMatchObject({ workspaceId: ACTOR.workspaceId, name: 'Kurta' });
    expect(written[1]).toEqual([
      expect.objectContaining({
        id: variantId,
        workspaceId: ACTOR.workspaceId,
        productId: PRODUCT_ROW.id,
        purchasePriceMinor: 400,
        status: 'active',
        onHand: 0,
        reserved: 0,
      }),
    ]);
    expect(product.currency).toBe('INR');
    expect(product.variants[0]!.stock).toEqual({ onHand: 0, reserved: 0, available: 0 });
    expect(JSON.stringify(product)).not.toContain('purchasePrice');
  });

  it('turns a unique-index loss on the variant insert into a field-level conflict', async () => {
    const violation = Object.assign(new Error('duplicate'), {
      code: '23505',
      constraint_name: 'product_variants_idx_0',
    });
    const { db } = createFakeDatabase([MEMBER, [], [PRODUCT_ROW], violation, [{ sku: 'SKU-M' }]]);
    const error = await refusal(
      createProduct(db, { actor: ACTOR, input: INPUT }, interimCatalogWritePolicy)
    );
    expect(error.kind).toBe('sku_conflict');
    expect(error.fields).toEqual({ 'variants.0.sku': expect.any(String) });
  });

  it('falls back to a generic conflict when the winning row is no longer visible', async () => {
    const violation = Object.assign(new Error('duplicate'), {
      code: '23505',
      constraint_name: 'product_variants_idx_0',
    });
    const { db } = createFakeDatabase([MEMBER, [], [PRODUCT_ROW], violation, []]);
    const error = await refusal(
      createProduct(db, { actor: ACTOR, input: INPUT }, interimCatalogWritePolicy)
    );
    expect(error.fields).toEqual({ variants: expect.any(String) });
  });

  it('lets any other database failure through unchanged', async () => {
    const failure = new Error('connection lost');
    const { db } = createFakeDatabase([MEMBER, [], failure]);
    await expect(
      createProduct(db, { actor: ACTOR, input: INPUT }, interimCatalogWritePolicy)
    ).rejects.toBe(failure);
  });

  it('skips the SKU pre-check for variants without a SKU', async () => {
    const failure = new Error('stop after the pre-check');
    const { db, calls } = createFakeDatabase([MEMBER, failure]);
    await expect(
      createProduct(
        db,
        { actor: ACTOR, input: { name: 'Gift wrap', variants: [{ salePriceMinor: 5 }] } },
        interimCatalogWritePolicy
      )
    ).rejects.toBe(failure);
    expect(calls.filter((call) => call.method === 'from')).toHaveLength(1);
  });
});
