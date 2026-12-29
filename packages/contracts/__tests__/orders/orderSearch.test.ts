import { listOrdersQuerySchema, searchOrdersBodySchema } from '../../src';

describe('body-only order search contract', () => {
  it('normalizes and bounds a literal search, combining the existing exact filters', () => {
    expect(searchOrdersBodySchema.parse({ search: '  SKU%_\\42  ', status: 'new' })).toEqual({
      search: 'SKU%_\\42',
      status: 'new',
      limit: 25,
    });
    expect(
      searchOrdersBodySchema.parse({ search: '+1 (202) 555-0100', orderNumber: 'ord-000001' })
    ).toMatchObject({ orderNumber: 'ORD-000001' });
  });
  it.each(['', 'ab', '%_!', '  a ', 'abc\nxyz', '\nabc', 'x'.repeat(129)])(
    'rejects invalid input %j',
    (search) => expect(searchOrdersBodySchema.safeParse({ search }).success).toBe(false)
  );
  it('preserves strict filters and legacy GET behavior', () => {
    expect(searchOrdersBodySchema.safeParse({ search: 'abc', limit: 101 }).success).toBe(false);
    expect(searchOrdersBodySchema.safeParse({ search: 'abc', limit: true }).success).toBe(false);
    expect(searchOrdersBodySchema.safeParse({ search: 'abc', limit: '25' }).success).toBe(false);
    expect(searchOrdersBodySchema.safeParse({ search: 'abc', unknown: 1 }).success).toBe(false);
    expect(
      searchOrdersBodySchema.safeParse({
        search: 'abc',
        createdFrom: '2026-12-02T00:00:00Z',
        createdTo: '2026-12-01T00:00:00Z',
      }).success
    ).toBe(false);
    expect(listOrdersQuerySchema.safeParse({ search: 'abc' }).success).toBe(false);
  });
});
