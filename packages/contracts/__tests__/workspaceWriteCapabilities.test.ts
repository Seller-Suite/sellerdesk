import { workspaceWriteCapabilitiesSchema } from '../src';

const scope = {
  workspaceId: '264442ff-4708-4ce5-84f6-999c19cc06d8',
  memberId: '27c192dc-2546-4504-a680-8773a763bfd4',
};
const disabled = {
  ...scope,
  currency: 'INR',
  permissions: [],
  canCreateOrder: false,
  canCreateProduct: false,
  canAdjustStock: false,
};
const enabled = {
  ...scope,
  currency: 'INR',
  permissions: ['orders.create', 'products.write'],
  canCreateOrder: true,
  canCreateProduct: true,
  canAdjustStock: true,
};

describe('workspace write capabilities contract', () => {
  it('accepts only actual endpoint permissions as necessary for true flags', () => {
    expect(workspaceWriteCapabilitiesSchema.parse(enabled)).toEqual(enabled);
    expect(workspaceWriteCapabilitiesSchema.parse(disabled)).toEqual(disabled);
    expect(
      workspaceWriteCapabilitiesSchema.safeParse({
        ...enabled,
        permissions: ['orders.create'],
        canCreateProduct: false,
        canAdjustStock: false,
      }).success
    ).toBe(true);
    expect(
      workspaceWriteCapabilitiesSchema.safeParse({
        ...enabled,
        permissions: ['products.write'],
        canCreateOrder: false,
        canCreateProduct: false,
      }).success
    ).toBe(true);
  });

  it('accepts actual unsupported monetary currency for stock and null only with all writes disabled', () => {
    expect(workspaceWriteCapabilitiesSchema.parse({ ...disabled, currency: null })).toMatchObject({
      currency: null,
    });
    expect(
      workspaceWriteCapabilitiesSchema.parse({
        ...enabled,
        currency: 'USD',
        canCreateOrder: false,
        canCreateProduct: false,
      })
    ).toMatchObject({ currency: 'USD', canAdjustStock: true });
  });

  it.each([
    { ...enabled, currency: null },
    { ...enabled, currency: 'USD' },
    { ...disabled, currency: 'INR ' },
    { ...disabled, currency: 'inr' },
    { ...disabled, currency: 'ZZZ' },
    { ...disabled, currency: undefined },
    { ...enabled, currency: null, canCreateOrder: false, canCreateProduct: false },
    { ...disabled, canCreateOrder: true },
    { ...disabled, canCreateProduct: true },
    { ...disabled, canAdjustStock: true },
    { ...enabled, permissions: ['orders.read', 'products.write'] },
    { ...enabled, permissions: ['orders.create', 'products.read'] },
    { ...enabled, permissions: ['unknown.permission'] },
    { ...disabled, canCreateOrder: 'false' },
    { ...disabled, memberId: 'invalid' },
    { ...disabled, workspaceId: 'invalid' },
    { ...disabled, rawEnv: { API_KEY: 'TEST-ONLY' } },
    { ...disabled, userId: scope.memberId },
  ])('rejects invalid, inconsistent or overbroad response %#', (body) => {
    expect(workspaceWriteCapabilitiesSchema.safeParse(body).success).toBe(false);
  });
});
