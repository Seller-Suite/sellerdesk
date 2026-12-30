import {
  basisPointsSchema,
  calculateCatalogSalePrice,
  minorUnitsSchema,
  type CatalogDiscount,
} from '@repo/contracts';

import {
  EMPTY_ROW_FIELDS,
  MONEY_TEXT_PATTERN,
  PERCENT_TEXT_PATTERN,
  PRICE_FRACTION_DIGITS,
} from './constants';
import type { DraftIssue, ProductDraft, VariantRowFields } from './types';

/** Names each field an issue can point at, so the editor and the validator agree without sharing strings. */
export const ISSUE_TARGETS = {
  options: 'options',
  variants: 'variants',
  productField: (field: 'name' | 'description' | 'category') => `product.${field}`,
  optionName: (optionId: string) => `option.${optionId}.name`,
  optionValues: (optionId: string) => `option.${optionId}.values`,
  value: (valueId: string) => `value.${valueId}`,
  rowField: (rowKey: string, field: 'sku' | 'regularPrice' | 'discount' | 'label') =>
    `row.${rowKey}.${field}`,
} as const;

/** Reads what was entered for a row, falling back to an empty row. */
export function getRowFields(draft: ProductDraft, rowKey: string): VariantRowFields {
  return draft.rowFields[rowKey] ?? EMPTY_ROW_FIELDS;
}

/** True when the text has nothing but whitespace. */
export function isBlank(text: string): boolean {
  return text.trim() === '';
}

/** Turns a decimal amount in major units into whole minor units using integer math; undefined if it is not valid. */
export function parseMajorUnitsToMinor(text: string): number | undefined {
  return parseScaledDecimal(text, MONEY_TEXT_PATTERN, minorUnitsSchema);
}

/** Turns a percentage with up to two decimals into basis points using integer math; undefined if it is not valid. */
export function parsePercentToBasisPoints(text: string): number | undefined {
  return parseScaledDecimal(text, PERCENT_TEXT_PATTERN, basisPointsSchema);
}

/** Scales a whole-and-fraction decimal string to an integer and checks it against the shared range schema. */
function parseScaledDecimal(
  text: string,
  pattern: RegExp,
  range: typeof minorUnitsSchema
): number | undefined {
  const match = pattern.exec(text.trim());
  if (!match) return undefined;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(PRICE_FRACTION_DIGITS, '0'));
  const scaled = whole * 10 ** PRICE_FRACTION_DIGITS + fraction;
  const parsed = range.safeParse(scaled);
  return parsed.success ? parsed.data : undefined;
}

/** Reads a row's discount entry into the contract shape; undefined for no discount or an unusable entry. */
export function parseDiscount(fields: VariantRowFields): CatalogDiscount | undefined {
  if (fields.discountKind === 'flat') {
    const amountMinor = parseMajorUnitsToMinor(fields.discountValue);
    return amountMinor === undefined ? undefined : { kind: 'flat', amountMinor };
  }
  if (fields.discountKind === 'percent') {
    const basisPoints = parsePercentToBasisPoints(fields.discountValue);
    return basisPoints === undefined ? undefined : { kind: 'percent', basisPoints };
  }
  return undefined;
}

/** A display-only estimate of the discounted price; the server computes the authoritative one. */
export function previewSalePriceMinor(fields: VariantRowFields): number | undefined {
  const regularPriceMinor = parseMajorUnitsToMinor(fields.regularPrice);
  const discount = parseDiscount(fields);
  if (regularPriceMinor === undefined || discount === undefined) return undefined;
  try {
    return calculateCatalogSalePrice(regularPriceMinor, discount);
  } catch {
    return undefined;
  }
}

/** Finds the message to show for a field: immediate issues always, the rest once errors are revealed. */
export function findVisibleIssueMessage(
  issues: DraftIssue[],
  target: string,
  showErrors: boolean
): string | undefined {
  return issues.find((issue) => issue.target === target && (showErrors || issue.immediate))
    ?.message;
}

/** True when a row holds anything the seller typed. */
export function hasEnteredRowFields(fields: VariantRowFields): boolean {
  return (
    !isBlank(fields.sku) ||
    !isBlank(fields.regularPrice) ||
    fields.discountKind !== 'none' ||
    !isBlank(fields.discountValue) ||
    Object.values(fields.discountEntries ?? {}).some((value) => !isBlank(value))
  );
}

/** Counts rows with typed details that no visible row uses, so the editor can say they are hidden, not lost. */
export function countHiddenRowEntries(draft: ProductDraft, visibleRowKeys: string[]): number {
  const visible = new Set(visibleRowKeys);
  return Object.entries(draft.rowFields).filter(
    ([rowKey, fields]) => !visible.has(rowKey) && hasEnteredRowFields(fields)
  ).length;
}
