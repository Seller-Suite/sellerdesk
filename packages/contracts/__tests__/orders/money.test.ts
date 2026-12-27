import {
  calculateLineAmounts,
  calculateOrderTotals,
  calculateTaxMinor,
  MAX_MINOR_UNITS,
  minorUnitsSchema,
  OrderDomainError,
  resolveOrderCurrency,
  orderQuantitySchema,
  stableStringify,
} from '../../src';

const line = { unitPriceMinor: 10_000, quantity: 2, discountMinor: 0, taxBasisPoints: 1800 };

/** Captures the domain error code thrown by a call. */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof OrderDomainError ? error.code : 'NOT_DOMAIN_ERROR';
  }
  return undefined;
}

describe('money schemas', () => {
  it.each([0, 1, 100, MAX_MINOR_UNITS])('accepts whole minor units %p', (amount) => {
    expect(minorUnitsSchema.safeParse(amount).success).toBe(true);
  });

  it.each([-1, 0.5, 10.25, NaN, Infinity, MAX_MINOR_UNITS + 1, Number.MAX_SAFE_INTEGER + 2, '10'])(
    'rejects invalid money %p',
    (amount) => {
      expect(minorUnitsSchema.safeParse(amount).success).toBe(false);
    }
  );

  it.each([0, -1, 1.5, NaN, 10_001])('rejects invalid quantity %p', (quantity) => {
    expect(orderQuantitySchema.safeParse(quantity).success).toBe(false);
  });

  it('accepts quantity 1 and the maximum', () => {
    expect(orderQuantitySchema.safeParse(1).success).toBe(true);
    expect(orderQuantitySchema.safeParse(10_000).success).toBe(true);
  });
});

describe('calculateTaxMinor', () => {
  it('rounds half up using integers', () => {
    expect(calculateTaxMinor(250, 100)).toBe(3);
    expect(calculateTaxMinor(249, 100)).toBe(2);
    expect(calculateTaxMinor(10_000, 1800)).toBe(1800);
    expect(calculateTaxMinor(0, 1800)).toBe(0);
    expect(calculateTaxMinor(1, 0)).toBe(0);
  });

  it('rejects out-of-range rates and amounts', () => {
    expect(codeOf(() => calculateTaxMinor(100, 10_001))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(codeOf(() => calculateTaxMinor(100, -1))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(codeOf(() => calculateTaxMinor(100, 1.5))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(codeOf(() => calculateTaxMinor(1.5, 100))).toBe('AMOUNT_OUT_OF_RANGE');
  });
});

describe('calculateLineAmounts', () => {
  it('computes gross, net, tax and total', () => {
    expect(calculateLineAmounts({ ...line, discountMinor: 2_000 })).toEqual({
      grossMinor: 20_000,
      discountMinor: 2_000,
      netMinor: 18_000,
      taxMinor: 3_240,
      totalMinor: 21_240,
    });
  });

  it('rejects a discount above the line amount but allows an equal one', () => {
    expect(codeOf(() => calculateLineAmounts({ ...line, discountMinor: 20_001 }))).toBe(
      'DISCOUNT_EXCEEDS_GROSS'
    );
    expect(calculateLineAmounts({ ...line, discountMinor: 20_000 }).totalMinor).toBe(0);
  });

  it('rejects invalid price, discount and quantity', () => {
    expect(codeOf(() => calculateLineAmounts({ ...line, unitPriceMinor: -1 }))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
    expect(codeOf(() => calculateLineAmounts({ ...line, unitPriceMinor: 99.5 }))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
    expect(codeOf(() => calculateLineAmounts({ ...line, discountMinor: 0.5 }))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
    expect(codeOf(() => calculateLineAmounts({ ...line, quantity: 0 }))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
    expect(codeOf(() => calculateLineAmounts({ ...line, quantity: 1.5 }))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
  });

  it('rejects a gross amount above the supported range', () => {
    expect(
      codeOf(() => calculateLineAmounts({ ...line, unitPriceMinor: MAX_MINOR_UNITS, quantity: 2 }))
    ).toBe('AMOUNT_OUT_OF_RANGE');
  });

  it('rejects a total that tax pushes above the supported range', () => {
    expect(
      codeOf(() =>
        calculateLineAmounts({
          unitPriceMinor: 1_500_000_000,
          quantity: 1,
          discountMinor: 0,
          taxBasisPoints: 10_000,
        })
      )
    ).toBe('AMOUNT_OUT_OF_RANGE');
  });
});

describe('calculateOrderTotals', () => {
  it('sums lines and shipping server-side', () => {
    expect(calculateOrderTotals([line, { ...line, discountMinor: 2_000 }], 5_000)).toEqual({
      subtotalMinor: 40_000,
      discountMinor: 2_000,
      taxMinor: 3_600 + 3_240,
      shippingMinor: 5_000,
      totalMinor: 23_600 + 21_240 + 5_000,
    });
  });

  it('rejects no lines, too many lines and invalid shipping', () => {
    expect(codeOf(() => calculateOrderTotals([], 0))).toBe('INVALID_LINE_COUNT');
    expect(codeOf(() => calculateOrderTotals(Array(101).fill(line), 0))).toBe('INVALID_LINE_COUNT');
    expect(codeOf(() => calculateOrderTotals([line], -5))).toBe('AMOUNT_OUT_OF_RANGE');
    expect(codeOf(() => calculateOrderTotals([line], 1.5))).toBe('AMOUNT_OUT_OF_RANGE');
  });

  it('rejects a subtotal or total above the supported range', () => {
    const big = { unitPriceMinor: 1_000_000_000, quantity: 1, discountMinor: 0, taxBasisPoints: 0 };
    expect(codeOf(() => calculateOrderTotals([big, big, big], 0))).toBe('AMOUNT_OUT_OF_RANGE');
    const mostlyShipping = { ...big, unitPriceMinor: 1_000 };
    expect(codeOf(() => calculateOrderTotals([mostlyShipping], MAX_MINOR_UNITS))).toBe(
      'AMOUNT_OUT_OF_RANGE'
    );
  });
});

describe('stableStringify', () => {
  it('sorts keys, keeps array order and drops undefined values', () => {
    expect(stableStringify({ b: 1, a: { d: [2, 1], c: null }, z: undefined })).toBe(
      '{"a":{"c":null,"d":[2,1]},"b":1}'
    );
    expect(stableStringify('x')).toBe('"x"');
    expect(stableStringify(7)).toBe('7');
  });
});

describe('resolveOrderCurrency', () => {
  it('uses the workspace currency when the launch allowlist supports it', () => {
    expect(resolveOrderCurrency('INR')).toBe('INR');
    expect(resolveOrderCurrency('INR', 'INR')).toBe('INR');
  });

  it('rejects an unsupported workspace currency and a mismatching request', () => {
    expect(codeOf(() => resolveOrderCurrency('USD'))).toBe('UNSUPPORTED_ORDER_CURRENCY');
    expect(codeOf(() => resolveOrderCurrency('USD', 'INR'))).toBe('UNSUPPORTED_ORDER_CURRENCY');
    expect(codeOf(() => resolveOrderCurrency('INR', 'USD'))).toBe('CURRENCY_MISMATCH');
  });
});
