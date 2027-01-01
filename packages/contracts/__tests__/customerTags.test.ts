import {
  addCustomerTagInputSchema,
  canonicalCustomerTagName,
  customerTagMutationSchema,
  customerTagSelectionSchema,
  removeCustomerTagInputSchema,
} from '../src/customerTags';

const tagId = '11111111-1111-4111-8111-111111111111';

describe('customer tag contract', () => {
  it('uses documented NFKC lower-case keys while retaining display spelling', () => {
    const input = addCustomerTagInputSchema.parse({
      expectedCustomerVersion: 1,
      tag: { kind: 'name', name: '  ＶＩＰ  ' },
    });
    expect(input.tag).toEqual({ kind: 'name', name: 'ＶＩＰ' });
    expect(canonicalCustomerTagName('ＶＩＰ')).toBe('vip');
    expect(canonicalCustomerTagName('A  B')).toBe('a  b');
  });
  it('counts Unicode code points and accepts 1–40 visible characters', () => {
    expect(
      customerTagSelectionSchema.safeParse({ kind: 'name', name: '🌺'.repeat(40) }).success
    ).toBe(true);
    expect(
      customerTagSelectionSchema.safeParse({ kind: 'name', name: '🌺'.repeat(41) }).success
    ).toBe(false);
    expect(customerTagSelectionSchema.safeParse({ kind: 'name', name: '   ' }).success).toBe(false);
    expect(customerTagSelectionSchema.safeParse({ kind: 'name', name: '\nVIP' }).success).toBe(
      false
    );
    expect(customerTagSelectionSchema.safeParse({ kind: 'name', name: 'a\nb' }).success).toBe(
      false
    );
  });
  it.each([
    { expectedCustomerVersion: 0 },
    { expectedCustomerVersion: 2147483647 },
    { expectedCustomerVersion: 1.2 },
    { expectedCustomerVersion: 1, customerId: tagId },
    { expectedCustomerVersion: 1, tag: { kind: 'existing', tagId, name: 'x' } },
  ])('rejects invalid or widened add input %o', (overrides) => {
    expect(
      addCustomerTagInputSchema.safeParse(
        Object.assign({ expectedCustomerVersion: 1, tag: { kind: 'existing', tagId } }, overrides)
      ).success
    ).toBe(false);
  });
  it('does not accept tag deletion or customer identity fields in removal body', () => {
    expect(removeCustomerTagInputSchema.safeParse({ expectedCustomerVersion: 1 }).success).toBe(
      true
    );
    expect(
      removeCustomerTagInputSchema.safeParse({ expectedCustomerVersion: 1, deleteTag: true })
        .success
    ).toBe(false);
  });
  it('requires exact response shape including actor, customer revision and association state', () => {
    const response = {
      actor: { workspaceId: tagId, memberId: tagId, userId: tagId },
      customerId: tagId,
      customerVersion: 2,
      tag: { id: tagId, name: 'VIP' },
      state: 'linked',
      changed: true,
    };
    expect(customerTagMutationSchema.parse(response)).toEqual(response);
    expect(
      customerTagMutationSchema.safeParse({ ...response, phone: '+12025550123' }).success
    ).toBe(false);
  });
});
