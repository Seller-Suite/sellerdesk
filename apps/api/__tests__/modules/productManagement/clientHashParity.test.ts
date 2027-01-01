import { hashProductCreateRequest } from '../../../../expo/src/catalog/createProductRecovery/productRequestHash';
import { createProductInputSchema } from '../../../src/modules/productManagement/schema';
import { hashProductRequest } from '../../../src/modules/productManagement/utils';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const MEMBER = '22222222-2222-4222-8222-222222222222';

/** Synthetic bodies covering historical (no suffix) and catalog-v1 (suffix) request shapes. */
const BODIES: [string, unknown][] = [
  [
    'historical single variant',
    { name: 'Kurta', variants: [{ label: 'M', sku: 'SKU-M', salePriceMinor: 1000 }] },
  ],
  [
    'historical multi variant with text and tax',
    {
      name: 'Café Tee ₹',
      description: 'Soft cotton',
      category: 'Tops',
      variants: [
        { label: 'S', salePriceMinor: 900, purchasePriceMinor: 300, taxBasisPoints: 500 },
        { label: 'M', sku: 'T-M', salePriceMinor: 950, taxBasisPoints: 1200 },
      ],
    },
  ],
  [
    'regular price only (suffix without options)',
    { name: 'Mug', variants: [{ label: 'Std', regularPriceMinor: 500 }] },
  ],
  [
    'options with percent discount, unsorted',
    {
      name: 'Shirt',
      variants: [
        {
          options: [
            { name: 'Size', value: 'M' },
            { name: 'Colour', value: 'Red' },
          ],
          sku: 'SH-M-R',
          regularPriceMinor: 1200,
          discount: { kind: 'percent', basisPoints: 1000 },
        },
        {
          options: [
            { name: 'Colour', value: 'Blue' },
            { name: 'Size', value: 'L' },
          ],
          regularPriceMinor: 1300,
          discount: { kind: 'flat', amountMinor: 100 },
        },
      ],
    },
  ],
];

describe('client product request hash matches the server canonical SHA', () => {
  it.each(BODIES)('%s', async (_name, body) => {
    const server = hashProductRequest(
      WORKSPACE.toUpperCase(),
      MEMBER.toUpperCase(),
      createProductInputSchema.parse(body)
    );
    expect(await hashProductCreateRequest(WORKSPACE, MEMBER, body)).toBe(server);
  });

  it('refuses a body the contract does not accept and a missing SHA-256 runtime', async () => {
    await expect(
      hashProductCreateRequest(WORKSPACE, MEMBER, { name: '', variants: [] })
    ).rejects.toThrow();
    await expect(
      hashProductCreateRequest(WORKSPACE, MEMBER, BODIES[0]![1], null as never)
    ).rejects.toThrow('Secure SHA-256 is unavailable.');
  });
});
