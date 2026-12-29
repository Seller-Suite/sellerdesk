import {
  catalogOptionNames,
  catalogOptionValues,
  catalogVariantDetails,
  catalogVariantOptions,
} from '@repo/database';

import { createProductInputSchema } from '../../../src/modules/productManagement/schema';
import {
  writeVariantDetails,
  readVariantDetails,
} from '../../../src/modules/productManagement/variantDetails';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';
const v1 = '33333333-3333-4333-8333-333333333333';
const v2 = '44444444-4444-4444-8444-444444444444';
const v3 = '55555555-5555-4555-8555-555555555555';
const name1 = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  workspaceId,
  name: 'Flavor',
  normalizedName: 'flavor',
};
const name2 = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  workspaceId,
  name: 'Pack',
  normalizedName: 'pack',
};
const value1 = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  workspaceId,
  optionNameId: name1.id,
  value: 'Tea',
  normalizedValue: 'tea',
};
const value2 = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  workspaceId,
  optionNameId: name2.id,
  value: '1 L',
  normalizedValue: '1 l',
};
const value3 = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  workspaceId,
  optionNameId: name2.id,
  value: '2 L',
  normalizedValue: '2 l',
};
const selections = [
  { nameId: name1.id, valueId: value1.id, name: name1.name, value: value1.value },
  { nameId: name2.id, valueId: value2.id, name: name2.name, value: value2.value },
];

const structured = createProductInputSchema.parse({
  name: 'Tea',
  variants: [
    {
      regularPriceMinor: 1000,
      discount: { kind: 'flat', amountMinor: 100 },
      options: [
        { name: 'Pack', value: '1 L' },
        { name: 'Flavor', value: 'Tea' },
      ],
    },
    {
      salePriceMinor: 800,
      options: [
        { name: ' flavor ', value: 'TEA' },
        { name: 'PACK', value: '2 L' },
      ],
    },
  ],
});

describe('catalog variant enrichment database mapping', () => {
  it('does six bounded statements for structured details, deduplicating dictionary identity and storing canonical keys', async () => {
    const { db, calls } = createFakeDatabase([
      [],
      [name2, name1],
      [],
      [value3, value2, value1],
      [],
      [],
    ]);
    const result = await db.transaction((tx) =>
      writeVariantDetails(tx, workspaceId, productId, [v1, v2], structured)
    );
    expect(argsOf(calls, 'insert')).toEqual([
      [catalogOptionNames],
      [catalogOptionValues],
      [catalogVariantDetails],
      [catalogVariantOptions],
    ]);
    expect(argsOf(calls, 'values')[0]?.[0]).toEqual([
      { workspaceId, name: 'Flavor', normalizedName: 'flavor' },
      { workspaceId, name: 'Pack', normalizedName: 'pack' },
    ]);
    expect(argsOf(calls, 'values')[1]?.[0]).toHaveLength(3);
    expect(argsOf(calls, 'values')[2]?.[0]).toEqual([
      expect.objectContaining({
        variantId: v1,
        regularPriceMinor: 1000,
        salePriceMinor: 900,
        discountKind: 'flat',
        combinationKey: name1.id + ':' + value1.id + '|' + name2.id + ':' + value2.id,
      }),
      expect.objectContaining({
        variantId: v2,
        regularPriceMinor: 800,
        salePriceMinor: 800,
        discountKind: null,
      }),
    ]);
    expect(argsOf(calls, 'values')[3]?.[0]).toHaveLength(4);
    expect(result.get(v1)).toEqual({
      regularPriceMinor: 1000,
      discount: { kind: 'flat', amountMinor: 100 },
      options: selections,
    });
    expect(result.get(v2)).toMatchObject({ regularPriceMinor: 800, discount: null });
  });

  it('retains pricing-only metadata without creating dictionary rows or extra stock; legacy variants need no metadata', async () => {
    const simple = createProductInputSchema.parse({
      name: 'Plain',
      variants: [{ regularPriceMinor: 999, discount: { kind: 'percent', basisPoints: 1000 } }],
    });
    const { db, calls } = createFakeDatabase([[]]);
    const result = await db.transaction((tx) =>
      writeVariantDetails(tx, workspaceId, productId, [v1], simple)
    );
    expect(result.get(v1)).toEqual({
      regularPriceMinor: 999,
      discount: { kind: 'percent', basisPoints: 1000 },
      options: [],
    });
    expect(argsOf(calls, 'insert')).toEqual([[catalogVariantDetails]]);
    expect(argsOf(calls, 'values')[0]?.[0]).toEqual([
      expect.objectContaining({
        salePriceMinor: 899,
        combinationKey: null,
        discountValue: 1000,
      }),
    ]);
    const legacy = createProductInputSchema.parse({
      name: 'Plain',
      variants: [{ salePriceMinor: 999 }],
    });
    const fake = createFakeDatabase([]);
    expect(
      await fake.db.transaction((tx) =>
        writeVariantDetails(tx, workspaceId, productId, [v2], legacy)
      )
    ).toEqual(new Map());
    expect(fake.calls).toEqual([]);
  });

  it('fails the surrounding transaction if bounded dictionary rows cannot be resolved', async () => {
    for (const [queue, message] of [
      [[[], []], 'Catalog option names not resolved.'],
      [[[], [name1, name2], [], [value1]], 'Catalog option values not resolved.'],
    ] as const) {
      const { db, calls } = createFakeDatabase([...queue]);
      await expect(
        db.transaction((tx) =>
          writeVariantDetails(tx, workspaceId, productId, [v1, v2], structured)
        )
      ).rejects.toThrow(message);
      expect(argsOf(calls, 'insert')).not.toContainEqual([catalogVariantDetails]);
    }
  });

  it('rebuilds strictly scoped details for flat, percentage, and non-discounted metadata; gracefully handles empty selections', async () => {
    const fake = createFakeDatabase([
      [
        { variantId: v1, regularPriceMinor: 1000, discountKind: 'flat', discountValue: 100 },
        { variantId: v2, regularPriceMinor: 500, discountKind: 'percent', discountValue: 200 },
        { variantId: v3, regularPriceMinor: 700, discountKind: null, discountValue: null },
      ],
      selections.map((selection) => ({ variantId: v1, ...selection })),
    ]);
    const result = await readVariantDetails(fake.db, workspaceId, [v1, v2, v3]);
    expect(result.get(v1)).toEqual({
      regularPriceMinor: 1000,
      discount: { kind: 'flat', amountMinor: 100 },
      options: selections,
    });
    expect(result.get(v2)).toEqual({
      regularPriceMinor: 500,
      discount: { kind: 'percent', basisPoints: 200 },
      options: [],
    });
    expect(result.get(v3)).toEqual({ regularPriceMinor: 700, discount: null, options: [] });
    expect(argsOf(fake.calls, 'innerJoin')).toHaveLength(2);
    const empty = createFakeDatabase([]);
    expect(await readVariantDetails(empty.db, workspaceId, [])).toEqual(new Map());
    expect(empty.calls).toEqual([]);
  });
});
