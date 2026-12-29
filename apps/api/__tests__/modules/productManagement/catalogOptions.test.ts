import { createHash } from 'node:crypto';

import {
  createProductInputSchema,
  labelForVariant,
  salePriceForVariant,
} from '../../../src/modules/productManagement/schema';
import { hashProductRequest } from '../../../src/modules/productManagement/utils';

const actor = {
  workspaceId: '11111111-1111-4111-8111-111111111111',
  memberId: '22222222-2222-4222-8222-222222222222',
};
const request = (variants: unknown[]) => ({ name: 'Tea', variants });
const first = {
  regularPriceMinor: 79900,
  discount: { kind: 'percent', basisPoints: 1000 },
  options: [
    { name: 'Flavor', value: 'Mango' },
    { name: 'Pack size', value: '1 L' },
  ],
};
const second = {
  regularPriceMinor: 79900,
  discount: { kind: 'flat', amountMinor: 10000 },
  options: [
    { name: 'Pack Size', value: '2 L' },
    { name: ' flavor ', value: 'Mango' },
  ],
};

describe('product catalog enriched variants', () => {
  it('preserves the exact historical hash and simple product shape', () => {
    const legacy = createProductInputSchema.parse(request([{ salePriceMinor: 79900 }]));
    const oldHash = createHash('sha256')
      .update(
        JSON.stringify([
          'product.create',
          actor.workspaceId,
          actor.memberId,
          'Tea',
          null,
          null,
          [[null, null, 79900, null, 0]],
        ])
      )
      .digest('hex');
    expect(hashProductRequest(actor.workspaceId, actor.memberId, legacy)).toBe(oldHash);
    expect(labelForVariant(legacy.variants[0]!)).toBeUndefined();
  });

  it('accepts arbitrary normalized option sets, derives labels and prices, and hashes the richer payload', () => {
    const parsed = createProductInputSchema.parse(request([first, second]));
    expect(labelForVariant(parsed.variants[0]!)).toBe('Flavor: Mango / Pack size: 1 L');
    expect(salePriceForVariant(parsed.variants[0]!)).toBe(71910);
    expect(salePriceForVariant(parsed.variants[1]!)).toBe(69900);
    const changed = createProductInputSchema.parse(
      request([{ ...first, discount: { kind: 'flat', amountMinor: 7990 } }, second])
    );
    expect(hashProductRequest(actor.workspaceId, actor.memberId, parsed)).not.toBe(
      hashProductRequest(actor.workspaceId, actor.memberId, changed)
    );
    const reversed = createProductInputSchema.parse(
      request([{ ...first, options: [...first.options].reverse() }, second])
    );
    expect(hashProductRequest(actor.workspaceId, actor.memberId, parsed)).toBe(
      hashProductRequest(actor.workspaceId, actor.memberId, reversed)
    );
  });

  it('refuses duplicate normalized combinations, repeated names and inconsistent dimension sets', () => {
    for (const variants of [
      [
        first,
        {
          ...second,
          label: 'another label',
          options: [
            { name: 'Ｆｌａｖｏｒ', value: 'MANGO' },
            { name: 'pack   size', value: '1 L' },
          ],
        },
      ],
      [
        {
          ...first,
          options: [
            { name: 'Pack size', value: '1 L' },
            { name: 'PACK SIZE', value: '2 L' },
          ],
        },
      ],
      [first, { ...second, options: [{ name: 'Color', value: 'Blue' }] }],
      [first, { salePriceMinor: 100, label: 'Legacy' }],
    ]) {
      expect(createProductInputSchema.safeParse(request(variants)).success).toBe(false);
    }
  });

  it('refuses missing price, invalid discount, client-computed and server-owned fields', () => {
    for (const variant of [
      {},
      { regularPriceMinor: 10, salePriceMinor: 9 },
      { regularPriceMinor: 10, discount: { kind: 'flat', amountMinor: 11 } },
      { salePriceMinor: 10, discount: { kind: 'flat', amountMinor: 1 } },
      { ...first, details: { regularPriceMinor: 1 } },
      { ...first, onHand: 1 },
      { ...first, options: [{ name: 'Flavor', value: 'x', workspaceId: actor.workspaceId }] },
    ]) {
      expect(createProductInputSchema.safeParse(request([variant])).success).toBe(false);
    }
  });
});
