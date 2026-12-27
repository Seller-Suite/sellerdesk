import { z } from 'zod';
import {
  BASIS_POINTS_MAX,
  MAX_MINOR_UNITS,
  ORDER_CURRENCIES,
  ORDER_LINE_QUANTITY_MAX,
  ORDER_LINES_MAX,
} from './constants';
import { OrderDomainError } from './errors';

/** A non-negative whole number of minor units (paise); floats, NaN and unsafe integers are rejected. */
export const minorUnitsSchema = z.int().min(0).max(MAX_MINOR_UNITS);
/** A tax rate in basis points, 100 = 1%. */
export const basisPointsSchema = z.int().min(0).max(BASIS_POINTS_MAX);
export const orderQuantitySchema = z.int().min(1).max(ORDER_LINE_QUANTITY_MAX);
export const orderCurrencySchema = z.enum(ORDER_CURRENCIES);

export type OrderCurrency = z.infer<typeof orderCurrencySchema>;

export type LineAmountInput = {
  unitPriceMinor: number;
  quantity: number;
  discountMinor: number;
  taxBasisPoints: number;
};

export type LineAmounts = {
  grossMinor: number;
  discountMinor: number;
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
};

export type OrderTotals = {
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  shippingMinor: number;
  totalMinor: number;
};

/** The order currency: the workspace's currency when the launch allowlist supports it; a differing requested currency is rejected. */
export function resolveOrderCurrency(
  workspaceCurrency: string,
  requestedCurrency?: string
): OrderCurrency {
  const supported = ORDER_CURRENCIES.find((currency) => currency === workspaceCurrency);
  if (!supported) {
    throw new OrderDomainError(
      'UNSUPPORTED_ORDER_CURRENCY',
      `Orders are not supported in ${workspaceCurrency} yet.`
    );
  }
  if (requestedCurrency !== undefined && requestedCurrency !== supported) {
    throw new OrderDomainError('CURRENCY_MISMATCH', 'Order currency must match the workspace.');
  }
  return supported;
}

/** Fails when an amount is not a whole number inside the supported range. */
function assertMinorUnits(amount: number): void {
  if (!minorUnitsSchema.safeParse(amount).success) {
    throw new OrderDomainError('AMOUNT_OUT_OF_RANGE', 'Amount must be whole minor units in range.');
  }
}

/** Tax on a net amount, rounded half up to a whole minor unit using integer arithmetic. */
export function calculateTaxMinor(netMinor: number, taxBasisPoints: number): number {
  assertMinorUnits(netMinor);
  if (!basisPointsSchema.safeParse(taxBasisPoints).success) {
    throw new OrderDomainError('AMOUNT_OUT_OF_RANGE', 'Tax rate must be 0 to 10000 basis points.');
  }
  return Math.floor((netMinor * taxBasisPoints + BASIS_POINTS_MAX / 2) / BASIS_POINTS_MAX);
}

/** Computes one line's gross, discount, net, tax and total from its snapshot price and quantity. */
export function calculateLineAmounts(line: LineAmountInput): LineAmounts {
  assertMinorUnits(line.unitPriceMinor);
  assertMinorUnits(line.discountMinor);
  if (!orderQuantitySchema.safeParse(line.quantity).success) {
    throw new OrderDomainError('AMOUNT_OUT_OF_RANGE', 'Quantity must be a whole number in range.');
  }
  const grossMinor = line.unitPriceMinor * line.quantity;
  assertMinorUnits(grossMinor);
  if (line.discountMinor > grossMinor) {
    throw new OrderDomainError('DISCOUNT_EXCEEDS_GROSS', 'Discount exceeds the line amount.');
  }
  const netMinor = grossMinor - line.discountMinor;
  const taxMinor = calculateTaxMinor(netMinor, line.taxBasisPoints);
  const totalMinor = netMinor + taxMinor;
  assertMinorUnits(totalMinor);
  return { grossMinor, discountMinor: line.discountMinor, netMinor, taxMinor, totalMinor };
}

/** Server-canonical order totals: the sum of the lines plus shipping, each step range checked. */
export function calculateOrderTotals(
  lines: readonly LineAmountInput[],
  shippingMinor: number
): OrderTotals {
  if (lines.length < 1 || lines.length > ORDER_LINES_MAX) {
    throw new OrderDomainError(
      'INVALID_LINE_COUNT',
      `An order needs 1 to ${ORDER_LINES_MAX} lines.`
    );
  }
  assertMinorUnits(shippingMinor);
  const totals: OrderTotals = {
    subtotalMinor: 0,
    discountMinor: 0,
    taxMinor: 0,
    shippingMinor,
    totalMinor: shippingMinor,
  };
  for (const line of lines) {
    const amounts = calculateLineAmounts(line);
    totals.subtotalMinor += amounts.grossMinor;
    totals.discountMinor += amounts.discountMinor;
    totals.taxMinor += amounts.taxMinor;
    totals.totalMinor += amounts.totalMinor;
    assertMinorUnits(totals.subtotalMinor);
    assertMinorUnits(totals.totalMinor);
  }
  return totals;
}
