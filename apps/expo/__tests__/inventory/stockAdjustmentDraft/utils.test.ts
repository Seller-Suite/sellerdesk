import {
  MAX_MINOR_UNITS,
  STOCK_REASON_MAX_LENGTH,
  adjustOnHand,
  adjustStockInputSchema,
} from '@repo/contracts';

import { STOCK_ADJUSTMENT_MESSAGES } from '@/inventory/stockAdjustmentDraft/constants';
import {
  EMPTY_STOCK_ADJUSTMENT_DRAFT,
  canAdjustStock,
  createStockAdjustmentDraftKey,
  createStockAdjustmentPermissionKey,
  parseStockQuantity,
  parseStockReason,
  previewStockAdjustment,
  readStockLevel,
  toStockSnapshot,
  validateStockAdjustmentDraft,
} from '@/inventory/stockAdjustmentDraft/utils';

jest.mock('@repo/contracts', () => {
  const actual = jest.requireActual('@repo/contracts');
  return { ...actual, adjustOnHand: jest.fn(actual.adjustOnHand) };
});

const scope = {
  userId: 'user-a',
  sessionId: 'session-a',
  openId: 'opening-a',
  workspaceId: '264442ff-4708-4ce5-84f6-999c19cc06d8',
  variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
};
const permissions = ['products.read', 'products.write'];
const permissionKey = createStockAdjustmentPermissionKey(permissions);
const stock = { ...scope, permissionKey, version: 1, onHand: 10, reserved: 4, available: 6 };
const validText = { quantity: '5', reason: 'Stock count correction' };

describe('parseStockQuantity', () => {
  it.each([
    ['5', 5],
    ['+5', 5],
    ['-3', -3],
    ['  7  ', 7],
    ['−4', -4],
    ['0007', 7],
    [String(MAX_MINOR_UNITS), MAX_MINOR_UNITS],
    [String(-MAX_MINOR_UNITS), -MAX_MINOR_UNITS],
  ])('accepts %j as %d', (text, expected) => {
    expect(parseStockQuantity(text)).toEqual({ ok: true, value: expected });
  });

  it.each(['', '   '])('requires a value for %j', (text) => {
    expect(parseStockQuantity(text)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_REQUIRED,
    });
  });

  it.each(['-', '+', '1.5', '1,5', '1e3', '0x10', '5 5', '--5', 'five', '٣'])(
    'rejects %j as not a whole number',
    (text) => {
      expect(parseStockQuantity(text)).toEqual({
        ok: false,
        error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_WHOLE_NUMBER,
      });
    }
  );

  it.each(['0', '-0', '+0', '000'])('rejects zero written as %j', (text) => {
    expect(parseStockQuantity(text)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_NONZERO,
    });
  });

  it.each([String(MAX_MINOR_UNITS + 1), String(-MAX_MINOR_UNITS - 1), '9'.repeat(400)])(
    'rejects %j as out of range',
    (text) => {
      expect(parseStockQuantity(text)).toEqual({
        ok: false,
        error: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_OUT_OF_RANGE,
      });
    }
  );
});

describe('parseStockReason', () => {
  it('trims the reason and returns it', () => {
    expect(parseStockReason('  Damaged in transit \n')).toEqual({
      ok: true,
      value: 'Damaged in transit',
    });
  });

  it('accepts the longest allowed reason and nine digits', () => {
    expect(parseStockReason('a'.repeat(STOCK_REASON_MAX_LENGTH)).ok).toBe(true);
    expect(parseStockReason('Counted 123456789 units').ok).toBe(true);
  });

  it.each(['', '   ', '\n'])('requires a reason for %j: it is never defaulted', (text) => {
    expect(parseStockReason(text)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED,
    });
  });

  it('fails closed for malformed non-text input', () => {
    expect(parseStockReason(undefined as unknown as string)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.REASON_INVALID,
    });
  });

  it('rejects a reason over the length cap', () => {
    expect(parseStockReason('a'.repeat(STOCK_REASON_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.REASON_TOO_LONG,
    });
  });

  it.each(['line one\nline two', 'tab\tseparated', 'bell\u0007'])(
    'rejects the multi-line or control text %j',
    (text) => {
      expect(parseStockReason(text)).toEqual({
        ok: false,
        error: STOCK_ADJUSTMENT_MESSAGES.REASON_SINGLE_LINE,
      });
    }
  );

  it.each(['mail me at seller@example.test', '98765 43210', '(022) 1234-5678', '9876543210'])(
    'rejects the contact details in %j',
    (text) => {
      expect(parseStockReason(text)).toEqual({
        ok: false,
        error: STOCK_ADJUSTMENT_MESSAGES.REASON_NO_CONTACT_DETAILS,
      });
    }
  );
});

describe('readStockLevel', () => {
  it('returns the level for the matching variant', () => {
    expect(readStockLevel(stock, scope, permissionKey)).toEqual({ onHand: 10, reserved: 4 });
  });

  it.each([
    ['missing', undefined],
    ['for another variant', { ...stock, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' }],
    ['for another workspace', { ...stock, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' }],
    ['for another user', { ...stock, userId: 'user-b' }],
    ['reserved above on hand', { ...stock, reserved: 11 }],
    ['negative on hand', { ...stock, onHand: -1, reserved: 0 }],
    ['fractional on hand', { ...stock, onHand: 1.5, reserved: 0 }],
    ['above the maximum', { ...stock, onHand: MAX_MINOR_UNITS + 1 }],
  ])('treats stock that is %s as unknown', (_name, candidate) => {
    expect(readStockLevel(candidate, scope, permissionKey)).toBeNull();
  });
});

describe('previewStockAdjustment', () => {
  const level = { onHand: 10, reserved: 4 };

  it('shows actual before and after for an addition', () => {
    expect(previewStockAdjustment(level, 5)).toEqual({
      ok: true,
      value: {
        before: { onHand: 10, reserved: 4, available: 6 },
        after: { onHand: 15, reserved: 4, available: 11 },
      },
    });
  });

  it('lets a removal use up all available stock but not reserved stock', () => {
    expect(previewStockAdjustment(level, -6)).toEqual({
      ok: true,
      value: {
        before: { onHand: 10, reserved: 4, available: 6 },
        after: { onHand: 4, reserved: 4, available: 0 },
      },
    });
    expect(previewStockAdjustment(level, -7)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.STOCK_BELOW_RESERVED,
    });
  });

  it('refuses a result above the stored maximum', () => {
    expect(previewStockAdjustment({ onHand: MAX_MINOR_UNITS, reserved: 0 }, 1)).toEqual({
      ok: false,
      error: STOCK_ADJUSTMENT_MESSAGES.STOCK_OVERFLOW,
    });
  });

  it('agrees with the shared adjustOnHand rule', () => {
    for (const quantity of [-6, -1, 1, 7, MAX_MINOR_UNITS - 10]) {
      const result = previewStockAdjustment(level, quantity);
      expect(result.ok && result.value.after).toEqual(
        toStockSnapshot(adjustOnHand(level, quantity))
      );
    }
  });

  it('does not hide an unexpected failure', () => {
    (adjustOnHand as jest.Mock).mockImplementationOnce(() => {
      throw new Error('unexpected');
    });
    expect(() => previewStockAdjustment(level, 1)).toThrow('unexpected');
  });
});

describe('validateStockAdjustmentDraft', () => {
  it('has no permission, no preview and no input without products.write', () => {
    expect(
      validateStockAdjustmentDraft({
        scope,
        stock,
        text: validText,
        permissions: ['products.read'],
      })
    ).toEqual({
      variantId: 'a69fe78d-94fe-4d1f-a6aa-e04712433bd8',
      unavailable: 'noPermission',
      scope,
      permissionKey: createStockAdjustmentPermissionKey(['products.read']),
      stockVersion: null,
      errors: {},
      before: null,
      preview: null,
      input: null,
    });
  });

  it.each([
    ['missing', undefined],
    ['for another variant', { ...stock, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' }],
    ['for another workspace', { ...stock, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' }],
    ['for another user', { ...stock, userId: 'user-b' }],
    ['invalid', { ...stock, reserved: 99 }],
  ])('shows no stock and is not ready when stock is %s', (_name, candidate) => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock: candidate,
      text: validText,
      permissions,
    });
    expect(result).toMatchObject({
      unavailable: 'stockUnavailable',
      before: null,
      preview: null,
      input: null,
    });
  });

  it('reports both required fields for an empty draft and still shows current stock', () => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock,
      text: EMPTY_STOCK_ADJUSTMENT_DRAFT,
      permissions,
    });
    expect(result.errors).toEqual({
      quantity: STOCK_ADJUSTMENT_MESSAGES.QUANTITY_REQUIRED,
      reason: STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED,
    });
    expect(result.before).toEqual({ onHand: 10, reserved: 4, available: 6 });
    expect(result.preview).toBeNull();
    expect(result.input).toBeNull();
  });

  it('is ready with the trimmed reason and the signed quantity', () => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock,
      text: { quantity: '-6', reason: '  Damaged  ' },
      permissions,
    });
    expect(result.errors).toEqual({});
    expect(result.input).toEqual({ quantity: -6, reason: 'Damaged' });
    expect(result.preview?.after).toEqual({ onHand: 4, reserved: 4, available: 0 });
  });

  it('keeps the preview but is not ready while the reason is missing', () => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock,
      text: { quantity: '5', reason: '' },
      permissions,
    });
    expect(result.preview?.after.onHand).toBe(15);
    expect(result.errors).toEqual({ reason: STOCK_ADJUSTMENT_MESSAGES.REASON_REQUIRED });
    expect(result.input).toBeNull();
  });

  it('blocks a removal into reserved stock on the quantity field', () => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock,
      text: { quantity: '-7', reason: 'Lost' },
      permissions,
    });
    expect(result.errors).toEqual({ quantity: STOCK_ADJUSTMENT_MESSAGES.STOCK_BELOW_RESERVED });
    expect(result.preview).toBeNull();
    expect(result.input).toBeNull();
  });
});

describe('canAdjustStock', () => {
  it('needs the products.write permission, not just products.read', () => {
    expect(canAdjustStock(['products.read'])).toBe(false);
    expect(canAdjustStock([])).toBe(false);
    expect(canAdjustStock(['products.write'])).toBe(false);
    expect(canAdjustStock(['products.read', 'products.write'])).toBe(true);
  });
});

describe('createStockAdjustmentDraftKey', () => {
  it('changes with the user, workspace, variant and permission', () => {
    const base = createStockAdjustmentDraftKey(scope, permissions);
    expect(createStockAdjustmentDraftKey({ ...scope }, permissions)).toBe(base);
    expect(createStockAdjustmentDraftKey({ ...scope, userId: 'user-b' }, permissions)).not.toBe(
      base
    );
    expect(
      createStockAdjustmentDraftKey(
        { ...scope, workspaceId: 'ca503747-30e6-4bf0-a788-f578e74c2ddf' },
        permissions
      )
    ).not.toBe(base);
    expect(
      createStockAdjustmentDraftKey(
        { ...scope, variantId: '4c5162e0-fe7a-4637-a6cb-09c135279df4' },
        permissions
      )
    ).not.toBe(base);
    expect(createStockAdjustmentDraftKey(scope, ['products.read'])).not.toBe(base);
  });

  it('does not confuse values that join to the same text', () => {
    expect(
      createStockAdjustmentDraftKey(
        { ...scope, userId: 'a:b', workspaceId: 'c', variantId: 'd' },
        permissions
      )
    ).not.toBe(
      createStockAdjustmentDraftKey(
        { ...scope, userId: 'a', workspaceId: 'b:c', variantId: 'd' },
        permissions
      )
    );
  });
});

describe('shared schema and exact source scope', () => {
  it.each([
    '',
    '  ',
    'a'.repeat(201),
    'a'.repeat(200),
    'a@example.test',
    '98765 43210',
    'line\nnext',
    '  Stock count correction  ',
    'Counted 123456789 units',
    'bell\u0007',
  ])('matches the shared reason validator for %j', (reason) => {
    const parsed = adjustStockInputSchema.safeParse({ quantity: 1, reason });
    const ui = parseStockReason(reason);
    expect(ui.ok).toBe(parsed.success);
    if (parsed.success && ui.ok) expect(ui.value).toBe(parsed.data.reason);
  });

  it.each([0, 1.5, MAX_MINOR_UNITS + 1])(
    'does not preview an invalid numeric quantity %s',
    (quantity) => {
      expect(previewStockAdjustment({ onHand: 10, reserved: 4 }, quantity).ok).toBe(false);
    }
  );

  it.each([
    { ...stock, sessionId: 'stale-session' },
    { ...stock, openId: 'stale-opening' },
    { ...stock, permissionKey: 'stale-permissions' },
    { ...stock, available: 100 },
    { ...stock, version: 0 },
    { ...stock, version: 1.5 },
  ])('rejects old or inconsistent server snapshot %#', (candidate) => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock: candidate,
      permissions,
      text: validText,
    });
    expect(result).toMatchObject({
      unavailable: 'stockUnavailable',
      input: null,
      preview: null,
      before: null,
      stockVersion: null,
    });
  });

  it('refuses a missing session/open identity and malformed client scope', () => {
    for (const invalid of [
      { ...scope, sessionId: '' },
      { ...scope, openId: '' },
      { ...scope, workspaceId: 'invalid' },
    ]) {
      expect(readStockLevel({ ...stock, ...invalid }, invalid, permissionKey)).toBeNull();
    }
  });

  it('returns only canonical request input with snapshot version and exact scope tags', () => {
    const result = validateStockAdjustmentDraft({
      scope,
      stock,
      permissions,
      text: { quantity: '+2', reason: '  Recount  ' },
    });
    expect(result).toMatchObject({
      scope,
      permissionKey,
      stockVersion: 1,
      input: { quantity: 2, reason: 'Recount' },
    });
    expect(adjustStockInputSchema.parse(result.input)).toEqual(result.input);
  });

  it('keys all permission, session and opening changes, but not permission ordering', () => {
    const key = createStockAdjustmentDraftKey(scope, permissions);
    expect(createStockAdjustmentDraftKey(scope, [...permissions].reverse())).toBe(key);
    expect(createStockAdjustmentDraftKey(scope, [...permissions, 'orders.read'])).not.toBe(key);
    expect(
      createStockAdjustmentDraftKey({ ...scope, sessionId: 'session-b' }, permissions)
    ).not.toBe(key);
    expect(createStockAdjustmentDraftKey({ ...scope, openId: 'opening-b' }, permissions)).not.toBe(
      key
    );
  });
});
