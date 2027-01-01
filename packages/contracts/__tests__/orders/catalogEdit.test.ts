import { editProductMetadataInputSchema } from '../../src/orders/catalogEdit';

const valid = {
  expectedMemberId: '33333333-3333-4333-8333-333333333333',
  expectedUserId: '44444444-4444-4444-8444-444444444444',
  expectedVersion: 1,
  name: '  Cotton kurta ',
  description: '   Description\nline 2 ',
  category: null,
};
describe('product metadata CAS contract', () => {
  it('normalizes metadata exactly like product creation and explicitly clears nullable fields', () => {
    expect(editProductMetadataInputSchema.parse(valid)).toEqual({
      expectedMemberId: '33333333-3333-4333-8333-333333333333',
      expectedUserId: '44444444-4444-4444-8444-444444444444',
      expectedVersion: 1,
      name: 'Cotton kurta',
      description: 'Description\nline 2',
      category: null,
    });
    expect(
      editProductMetadataInputSchema.parse({ ...valid, description: null }).description
    ).toBeNull();
  });
  it.each([
    { expectedMemberId: undefined },
    { expectedUserId: undefined },
    { expectedVersion: 0 },
    { expectedVersion: 2_147_483_647 },
    { name: '   ' },
    { name: 'x\ny' },
    { category: '' },
    { description: '\0' },
    { description: undefined },
    { category: undefined },
    { status: 'archived' },
    { variants: [] },
    { salePriceMinor: 500 },
    { sku: 'SKU' },
    { workspaceId: 'other' },
  ])('rejects invalid or out-of-scope input %p', (change) => {
    expect(editProductMetadataInputSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});
