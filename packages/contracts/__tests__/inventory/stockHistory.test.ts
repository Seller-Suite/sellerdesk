import {
  STOCK_HISTORY_CURSOR_MAX_LENGTH,
  STOCK_HISTORY_DEFAULT_LIMIT,
  STOCK_HISTORY_MAX_LIMIT,
  stockHistoryItemSchema,
  stockHistoryQuerySchema,
  stockHistoryResponseSchema,
  stockHistorySource,
  stockMovementDeltas,
} from '../../src';

const ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';

const ITEM = {
  id: ID,
  kind: 'adjustment',
  source: 'manual_adjustment',
  occurredAt: '2026-01-01T00:00:00.000Z',
  variant: { id: ID, productId: ID, productName: 'Kurta', variantLabel: null, sku: null },
  onHandDelta: 5,
  reservedDelta: 0,
  availableDelta: 5,
  availableBefore: null,
  availableAfter: null,
  order: null,
  actor: null,
  note: null,
};

describe('stockMovementDeltas', () => {
  it.each([
    ['reserve', 4, { onHandDelta: 0, reservedDelta: 4, availableDelta: -4 }],
    ['release', 4, { onHandDelta: 0, reservedDelta: -4, availableDelta: 4 }],
    ['deduct', 4, { onHandDelta: -4, reservedDelta: -4, availableDelta: 0 }],
    ['restock', 4, { onHandDelta: 4, reservedDelta: 0, availableDelta: 4 }],
    ['adjustment', 4, { onHandDelta: 4, reservedDelta: 0, availableDelta: 4 }],
    ['adjustment', -3, { onHandDelta: -3, reservedDelta: 0, availableDelta: -3 }],
  ] as const)('%s of %i', (kind, quantity, expected) => {
    expect(stockMovementDeltas(kind, quantity)).toEqual(expected);
  });

  it('maps only an adjustment to a manual source', () => {
    expect(stockHistorySource('adjustment')).toBe('manual_adjustment');
    for (const kind of ['reserve', 'release', 'deduct', 'restock'] as const) {
      expect(stockHistorySource(kind)).toBe('order');
    }
  });
});

describe('stockHistoryQuerySchema', () => {
  it('defaults the limit and accepts no filters', () => {
    expect(stockHistoryQuerySchema.parse({})).toEqual({ limit: STOCK_HISTORY_DEFAULT_LIMIT });
  });

  it('accepts millisecond precision and whole seconds, nothing finer', () => {
    expect(
      stockHistoryQuerySchema.parse({
        from: '2026-01-01T00:00:00Z',
        to: '2026-01-01T00:00:00.123Z',
      })
    ).toMatchObject({ from: '2026-01-01T00:00:00Z', to: '2026-01-01T00:00:00.123Z' });
  });

  it('accepts year 0001 and valid leap dates without losing millisecond precision', () => {
    const bounds = {
      from: '0001-01-01T00:00:00.001Z',
      to: '2000-02-29T23:59:59.999Z',
    };
    expect(stockHistoryQuerySchema.parse(bounds)).toMatchObject(bounds);
  });

  it('lowercases ids and coerces the limit from a query string', () => {
    const parsed = stockHistoryQuerySchema.parse({
      limit: '50',
      cursor: 'abc_DEF-123',
      productId: ID.toUpperCase(),
      variantId: ID,
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z',
    });
    expect(parsed).toMatchObject({
      limit: 50,
      cursor: 'abc_DEF-123',
      productId: ID,
      variantId: ID,
    });
  });

  it.each([
    { limit: '0' },
    { limit: String(STOCK_HISTORY_MAX_LIMIT + 1) },
    { limit: '1.5' },
    { cursor: 'not a token' },
    { cursor: 'ab.cd' },
    { cursor: '' },
    { cursor: 'a'.repeat(STOCK_HISTORY_CURSOR_MAX_LENGTH + 1) },
    { productId: 'nope' },
    { variantId: '' },
    { from: 'yesterday' },
    { to: '2026-01-01' },
    { from: '0000-01-01T00:00:00Z' },
    { to: '0000-02-29T00:00:00.000Z' },
    { from: '0001-02-29T00:00:00Z' },
    { from: '2026-01-01T00:00:00.1239Z' },
    { to: '2026-01-01T00:00:00.123456Z' },
    { workspaceId: ID },
    { from: '2026-02-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' },
    { from: '2026-01-01T00:00:00.000Z', to: '2026-01-01T00:00:00.000Z' },
  ])('rejects %j', (query) => {
    expect(stockHistoryQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('stockHistoryItemSchema', () => {
  it('accepts a row with explicit nulls for unavailable fields', () => {
    expect(stockHistoryItemSchema.parse(ITEM)).toEqual(ITEM);
  });

  it('never accepts an invented stock level', () => {
    expect(stockHistoryItemSchema.safeParse({ ...ITEM, availableBefore: 3 }).success).toBe(false);
    expect(stockHistoryItemSchema.safeParse({ ...ITEM, availableAfter: 8 }).success).toBe(false);
  });

  it('rejects an available change that is not on-hand less reserved', () => {
    expect(stockHistoryItemSchema.safeParse({ ...ITEM, availableDelta: 4 }).success).toBe(false);
  });

  it('rejects unknown keys and a missing nullable field', () => {
    expect(stockHistoryItemSchema.safeParse({ ...ITEM, workspaceId: ID }).success).toBe(false);
    const { note: _note, ...withoutNote } = ITEM;
    expect(stockHistoryItemSchema.safeParse(withoutNote).success).toBe(false);
  });
});

describe('stockHistoryResponseSchema', () => {
  const ACCESS = { order: true, actor: true, note: false };

  it('accepts a page with a cursor and access flags', () => {
    expect(
      stockHistoryResponseSchema.parse({ items: [ITEM], nextCursor: ID, access: ACCESS })
    ).toMatchObject({ nextCursor: ID, access: ACCESS });
  });

  const visibleItem = {
    ...ITEM,
    order: { id: ID, orderNumber: 'TEST-1' },
    actor: { memberId: ID, displayName: 'Test member' },
    note: 'Test note',
  };

  it('accepts populated permitted fields and null restricted fields', () => {
    const access = { order: true, actor: true, note: true };
    expect(
      stockHistoryResponseSchema.parse({ items: [ITEM, visibleItem], nextCursor: null, access })
    ).toMatchObject({ items: [ITEM, visibleItem], access });
    expect(
      stockHistoryResponseSchema.safeParse({
        items: [ITEM],
        nextCursor: null,
        access: { order: false, actor: false, note: false },
      }).success
    ).toBe(true);
  });

  it.each(['order', 'actor', 'note'] as const)(
    'rejects a populated restricted %s on a later row',
    (field) => {
      const access = { order: true, actor: true, note: true, [field]: false };
      expect(
        stockHistoryResponseSchema.safeParse({
          items: [ITEM, visibleItem],
          nextCursor: null,
          access,
        }).success
      ).toBe(false);
    }
  );

  it('accepts an opaque token as the next cursor and refuses anything else', () => {
    const page = { items: [], access: ACCESS };
    expect(stockHistoryResponseSchema.safeParse({ ...page, nextCursor: 'dG9rZW4' }).success).toBe(
      true
    );
    expect(
      stockHistoryResponseSchema.safeParse({ ...page, nextCursor: 'not a token' }).success
    ).toBe(false);
    expect(stockHistoryResponseSchema.safeParse({ ...page, nextCursor: 7 }).success).toBe(false);
  });

  it('requires access flags so a null is never ambiguous', () => {
    expect(stockHistoryResponseSchema.safeParse({ items: [], nextCursor: null }).success).toBe(
      false
    );
  });

  it('refuses a page larger than the bound', () => {
    const items = Array.from({ length: STOCK_HISTORY_MAX_LIMIT + 1 }, () => ITEM);
    expect(
      stockHistoryResponseSchema.safeParse({ items, nextCursor: null, access: ACCESS }).success
    ).toBe(false);
  });
});
