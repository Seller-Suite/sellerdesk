import { STOCK_HISTORY_CURSOR_MAX_LENGTH } from '@repo/contracts';

import {
  decodeStockHistoryCursor,
  encodeStockHistoryCursor,
  normalizeStockHistoryFilters,
} from '../../../src/modules/inventory/cursor';
import type { StockHistoryFilters } from '../../../src/modules/inventory/types';

const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const OTHER_WORKSPACE = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const VARIANT = '9b2f4c1d-7e3a-4f58-8a6b-2d1c0e9f8a7b';
const ANCHOR = { createdAtMs: Date.UTC(2026, 0, 1, 0, 0, 0, 123), id: VARIANT };
const NO_FILTERS: StockHistoryFilters = {
  productId: null,
  variantId: null,
  fromMs: null,
  toMs: null,
};

/** Rewrites the readable text inside a token and re-encodes it, as a tamperer would. */
function rewrite(token: string, edit: (plain: string) => string) {
  return Buffer.from(edit(Buffer.from(token, 'base64url').toString('utf8')), 'utf8').toString(
    'base64url'
  );
}

describe('normalizeStockHistoryFilters', () => {
  it('lowercases ids and cuts times to epoch milliseconds', () => {
    expect(
      normalizeStockHistoryFilters({
        productId: VARIANT.toUpperCase(),
        variantId: undefined,
        from: '2026-01-01T00:00:00Z',
        to: '2026-01-01T00:00:00.1239Z',
      })
    ).toEqual({
      productId: VARIANT,
      variantId: null,
      fromMs: Date.UTC(2026, 0, 1),
      toMs: Date.UTC(2026, 0, 1, 0, 0, 0, 123),
    });
  });

  it('treats the same instant written two ways as one filter', () => {
    const a = normalizeStockHistoryFilters({ from: '2026-01-01T00:00:00Z' });
    const b = normalizeStockHistoryFilters({ from: '2026-01-01T00:00:00.000Z' });
    expect(a).toEqual(b);
  });
});

describe('stock history cursor', () => {
  it('round-trips the anchor for the same workspace and filters', () => {
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    expect(decodeStockHistoryCursor(token, WORKSPACE, NO_FILTERS)).toEqual(ANCHOR);
    expect(decodeStockHistoryCursor(token, WORKSPACE.toUpperCase(), NO_FILTERS)).toEqual(ANCHOR);
  });

  it('is bounded, URL-safe and shows no readable id or time', () => {
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    expect(token.length).toBeLessThan(STOCK_HISTORY_CURSOR_MAX_LENGTH);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(token).not.toContain(VARIANT);
    expect(token).not.toContain(String(ANCHOR.createdAtMs));
  });

  it('is rejected for another workspace', () => {
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    expect(decodeStockHistoryCursor(token, OTHER_WORKSPACE, NO_FILTERS)).toBeNull();
  });

  it.each<[string, Partial<StockHistoryFilters>]>([
    ['a product filter', { productId: VARIANT }],
    ['a variant filter', { variantId: VARIANT }],
    ['a start time', { fromMs: 1 }],
    ['an end time', { toMs: 2 }],
  ])('is rejected when %s is added', (_name, extra) => {
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    expect(decodeStockHistoryCursor(token, WORKSPACE, { ...NO_FILTERS, ...extra })).toBeNull();
  });

  it('is rejected when a filter it was issued with changes or is dropped', () => {
    const filters = { ...NO_FILTERS, variantId: VARIANT, fromMs: 5 };
    const token = encodeStockHistoryCursor(WORKSPACE, filters, ANCHOR);
    expect(decodeStockHistoryCursor(token, WORKSPACE, filters)).toEqual(ANCHOR);
    expect(decodeStockHistoryCursor(token, WORKSPACE, { ...filters, fromMs: 6 })).toBeNull();
    expect(decodeStockHistoryCursor(token, WORKSPACE, { ...filters, variantId: null })).toBeNull();
  });

  it('is rejected when its anchor id, time, version or tag is altered', () => {
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    const decode = (value: string) => decodeStockHistoryCursor(value, WORKSPACE, NO_FILTERS);
    expect(decode(rewrite(token, (plain) => plain.replace(VARIANT, OTHER_WORKSPACE)))).toBeNull();
    expect(decode(rewrite(token, (plain) => plain.replace('|1767', '|1768')))).toBeNull();
    expect(decode(rewrite(token, (plain) => plain.replace(/^1\|/, '2|')))).toBeNull();
    const changedTag = rewrite(
      token,
      (plain) => plain.slice(0, -1) + (plain.endsWith('f') ? '0' : 'f')
    );
    expect(changedTag).not.toBe(token);
    expect(decode(changedTag)).toBeNull();
    expect(decode(rewrite(token, (plain) => plain.slice(0, -2)))).toBeNull();
  });

  it.each([
    '',
    'x',
    'not a token',
    'a'.repeat(STOCK_HISTORY_CURSOR_MAX_LENGTH + 1),
    Buffer.from('1|1|nope|nope').toString('base64url'),
    Buffer.from(`1|${'9'.repeat(16)}|${VARIANT}|${'a'.repeat(32)}`).toString('base64url'),
    Buffer.from(`1|99999999999999|${VARIANT}|${'a'.repeat(32)}`).toString('base64url'),
    VARIANT,
  ])('is rejected when malformed: %#', (token) => {
    expect(decodeStockHistoryCursor(token, WORKSPACE, NO_FILTERS)).toBeNull();
  });

  it('is rejected when its text carries stray bits that decode to the same bytes', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const token = encodeStockHistoryCursor(WORKSPACE, NO_FILTERS, ANCHOR);
    // The plain text is 85 bytes, so the last character holds four unused bits; flipping the lowest one
    // gives different text for the same bytes.
    const alias = token.slice(0, -1) + alphabet[alphabet.indexOf(token.at(-1)!) ^ 1];
    expect(alias).not.toBe(token);
    expect(Buffer.from(alias, 'base64url').equals(Buffer.from(token, 'base64url'))).toBe(true);
    expect(decodeStockHistoryCursor(alias, WORKSPACE, NO_FILTERS)).toBeNull();
    expect(decodeStockHistoryCursor(token + '=', WORKSPACE, NO_FILTERS)).toBeNull();
  });
});
