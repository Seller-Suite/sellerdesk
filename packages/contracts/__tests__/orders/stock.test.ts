import {
  adjustOnHand,
  applyStockMovement,
  assertStockLevel,
  availableStock,
  OrderDomainError,
  stockLevelSchema,
  stockMovementKey,
  type StockLevel,
  type StockMovement,
} from '../../src';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const LINE_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_LINE_ID = '33333333-3333-4333-8333-333333333333';

/** A stock movement for the shared test order line. */
const movement = (
  kind: StockMovement['kind'],
  quantity: number,
  extra: Partial<StockMovement> = {}
): StockMovement => ({ orderId: ORDER_ID, lineId: LINE_ID, kind, quantity, ...extra });

/** Captures the domain error code thrown by a call. */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof OrderDomainError ? error.code : 'NOT_DOMAIN_ERROR';
  }
  return undefined;
}

/** Applies movements in order, returning the final level and ledger. */
function applyAll(level: StockLevel, steps: StockMovement[]) {
  let current = { level, movements: [] as readonly StockMovement[] };
  for (const step of steps) {
    const result = applyStockMovement(current.level, current.movements, step);
    current = { level: result.level, movements: result.movements };
  }
  return current;
}

describe('stock level', () => {
  it('derives available as on hand minus reserved', () => {
    expect(availableStock({ onHand: 10, reserved: 4 })).toBe(6);
  });

  it('validates whole, non-negative levels that never over-reserve', () => {
    expect(stockLevelSchema.safeParse({ onHand: 5, reserved: 5 }).success).toBe(true);
    expect(stockLevelSchema.safeParse({ onHand: 5, reserved: 6 }).success).toBe(false);
    expect(stockLevelSchema.safeParse({ onHand: -1, reserved: 0 }).success).toBe(false);
    expect(stockLevelSchema.safeParse({ onHand: 1.5, reserved: 0 }).success).toBe(false);
    expect(stockLevelSchema.safeParse({ onHand: 5, reserved: 0, extra: 1 }).success).toBe(false);
    expect(() => assertStockLevel({ onHand: 5, reserved: 0 })).not.toThrow();
    expect(codeOf(() => assertStockLevel({ onHand: 1, reserved: 2 }))).toBe('STOCK_INVARIANT');
  });

  it('builds the movement key from order, line and kind', () => {
    expect(stockMovementKey(movement('reserve', 1))).toBe(`${ORDER_ID}:${LINE_ID}:reserve`);
  });
});

describe('reserve, release, deduct and restock', () => {
  const level: StockLevel = { onHand: 10, reserved: 0 };

  it('reserves up to the available quantity and not beyond', () => {
    const reserved = applyStockMovement(level, [], movement('reserve', 10));
    expect(reserved).toMatchObject({ level: { onHand: 10, reserved: 10 }, applied: true });
    expect(
      codeOf(() =>
        applyStockMovement(reserved.level, [], movement('reserve', 1, { lineId: OTHER_LINE_ID }))
      )
    ).toBe('INSUFFICIENT_STOCK');
    expect(codeOf(() => applyStockMovement(level, [], movement('reserve', 11)))).toBe(
      'INSUFFICIENT_STOCK'
    );
  });

  it('releases a reservation exactly once', () => {
    const afterReserve = applyAll(level, [movement('reserve', 3)]);
    const released = applyStockMovement(
      afterReserve.level,
      afterReserve.movements,
      movement('release', 3)
    );
    expect(released.level).toEqual({ onHand: 10, reserved: 0 });
    const repeat = applyStockMovement(released.level, released.movements, movement('release', 3));
    expect(repeat).toMatchObject({ applied: false, level: { onHand: 10, reserved: 0 } });
    expect(repeat.movements).toBe(released.movements);
  });

  it('deducts a reservation at shipment and cannot release it afterwards', () => {
    const shipped = applyAll(level, [movement('reserve', 3), movement('deduct', 3)]);
    expect(shipped.level).toEqual({ onHand: 7, reserved: 0 });
    expect(
      codeOf(() => applyStockMovement(shipped.level, shipped.movements, movement('release', 3)))
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
  });

  it('cannot deduct after a release', () => {
    const released = applyAll(level, [movement('reserve', 3), movement('release', 3)]);
    expect(
      codeOf(() => applyStockMovement(released.level, released.movements, movement('deduct', 3)))
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
  });

  it('rejects release or deduct without a reservation, or for another quantity', () => {
    expect(codeOf(() => applyStockMovement(level, [], movement('release', 1)))).toBe(
      'STOCK_MOVEMENT_NOT_ALLOWED'
    );
    expect(codeOf(() => applyStockMovement(level, [], movement('deduct', 1)))).toBe(
      'STOCK_MOVEMENT_NOT_ALLOWED'
    );
    const reserved = applyAll(level, [movement('reserve', 3)]);
    expect(
      codeOf(() => applyStockMovement(reserved.level, reserved.movements, movement('release', 2)))
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
    expect(
      codeOf(() => applyStockMovement(reserved.level, reserved.movements, movement('deduct', 4)))
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
  });

  it('restocks only inspected, deducted goods and only once', () => {
    const shipped = applyAll(level, [movement('reserve', 3), movement('deduct', 3)]);
    expect(
      codeOf(() => applyStockMovement(shipped.level, shipped.movements, movement('restock', 3)))
    ).toBe('RESTOCK_NOT_INSPECTED');
    expect(
      codeOf(() =>
        applyStockMovement(
          shipped.level,
          shipped.movements,
          movement('restock', 3, { inspected: false })
        )
      )
    ).toBe('RESTOCK_NOT_INSPECTED');
    const restocked = applyStockMovement(
      shipped.level,
      shipped.movements,
      movement('restock', 2, { inspected: true })
    );
    expect(restocked.level).toEqual({ onHand: 9, reserved: 0 });
    const repeat = applyStockMovement(
      restocked.level,
      restocked.movements,
      movement('restock', 2, { inspected: true })
    );
    expect(repeat.applied).toBe(false);
    expect(repeat.level).toEqual({ onHand: 9, reserved: 0 });
  });

  it('rejects a restock without a deduction or above the deducted quantity', () => {
    const reservedOnly = applyAll(level, [movement('reserve', 3)]);
    expect(
      codeOf(() =>
        applyStockMovement(
          reservedOnly.level,
          reservedOnly.movements,
          movement('restock', 1, { inspected: true })
        )
      )
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
    const shipped = applyAll(level, [movement('reserve', 3), movement('deduct', 3)]);
    expect(
      codeOf(() =>
        applyStockMovement(
          shipped.level,
          shipped.movements,
          movement('restock', 4, { inspected: true })
        )
      )
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
  });

  it('treats the same key with another quantity as a conflict', () => {
    const reserved = applyAll(level, [movement('reserve', 3)]);
    expect(
      codeOf(() => applyStockMovement(reserved.level, reserved.movements, movement('reserve', 2)))
    ).toBe('STOCK_MOVEMENT_CONFLICT');
  });

  it('keeps movements of other lines and orders separate', () => {
    const reserved = applyAll(level, [movement('reserve', 3)]);
    const otherLine = applyStockMovement(
      reserved.level,
      reserved.movements,
      movement('reserve', 2, { lineId: OTHER_LINE_ID })
    );
    expect(otherLine).toMatchObject({ applied: true, level: { onHand: 10, reserved: 5 } });
    const otherOrder = applyStockMovement(
      reserved.level,
      reserved.movements,
      movement('reserve', 2, { orderId: '44444444-4444-4444-8444-444444444444' })
    );
    expect(otherOrder.applied).toBe(true);
    expect(
      codeOf(() =>
        applyStockMovement(
          reserved.level,
          reserved.movements,
          movement('release', 3, { lineId: OTHER_LINE_ID })
        )
      )
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
    expect(
      codeOf(() =>
        applyStockMovement(
          reserved.level,
          reserved.movements,
          movement('release', 3, { orderId: '44444444-4444-4444-8444-444444444444' })
        )
      )
    ).toBe('STOCK_MOVEMENT_NOT_ALLOWED');
  });

  it('rejects an invalid starting level and invalid quantities', () => {
    expect(
      codeOf(() => applyStockMovement({ onHand: 1, reserved: 2 }, [], movement('reserve', 1)))
    ).toBe('STOCK_INVARIANT');
    expect(codeOf(() => applyStockMovement(level, [], movement('reserve', 0)))).toBe(
      'STOCK_INVARIANT'
    );
    expect(codeOf(() => applyStockMovement(level, [], movement('reserve', 1.5)))).toBe(
      'STOCK_INVARIANT'
    );
  });
});

describe('adjustOnHand', () => {
  it('applies a count correction', () => {
    expect(adjustOnHand({ onHand: 5, reserved: 2 }, 3)).toEqual({ onHand: 8, reserved: 2 });
    expect(adjustOnHand({ onHand: 5, reserved: 2 }, -3)).toEqual({ onHand: 2, reserved: 2 });
  });

  it('rejects an adjustment below reserved, below zero or fractional', () => {
    expect(codeOf(() => adjustOnHand({ onHand: 5, reserved: 2 }, -4))).toBe('STOCK_INVARIANT');
    expect(codeOf(() => adjustOnHand({ onHand: 5, reserved: 0 }, -6))).toBe('STOCK_INVARIANT');
    expect(codeOf(() => adjustOnHand({ onHand: 5, reserved: 0 }, 0.5))).toBe('STOCK_INVARIANT');
    expect(codeOf(() => adjustOnHand({ onHand: 5, reserved: 0 }, NaN))).toBe('STOCK_INVARIANT');
    expect(codeOf(() => adjustOnHand({ onHand: 1, reserved: 2 }, 1))).toBe('STOCK_INVARIANT');
  });
});
