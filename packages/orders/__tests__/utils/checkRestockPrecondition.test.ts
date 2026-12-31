import { checkRestockPrecondition } from '../../src/utils';
import {
  buildReturnPosition,
  buildReturnPositionLine,
  LINE_ID,
  SECOND_LINE_ID,
} from './orderFixtures';

const ORDER = { version: 3, returnStatus: 'received' };
const REVIEWED = [{ orderItemId: LINE_ID, quantity: 1, cap: 2 }];
const SENT = [{ orderItemId: LINE_ID, quantity: 1 }];
const POSITION = buildReturnPosition({
  orderVersion: 3,
  returnStatus: 'received',
  lines: [
    buildReturnPositionLine({ orderItemId: LINE_ID, orderedQuantity: 2, deductedQuantity: 2 }),
  ],
});

/** Runs the check with a verified, open position and a matching review unless the test says otherwise. */
function check(overrides: Partial<Parameters<typeof checkRestockPrecondition>[0]> = {}) {
  return checkRestockPrecondition({
    position: POSITION,
    order: ORDER,
    permitted: true,
    refreshing: false,
    reviewed: REVIEWED,
    sent: SENT,
    ...overrides,
  });
}

describe('checkRestockPrecondition', () => {
  it('allows a reviewed restock that matches the verified, open position', () => {
    expect(check()).toBeNull();
  });

  it('refuses without the permission, before anything else', () => {
    expect(check({ permitted: false, position: undefined })).toBe('permission');
  });

  it('refuses a missing, refreshing or out-of-date position as stale', () => {
    expect(check({ position: undefined })).toBe('stale');
    expect(check({ refreshing: true })).toBe('stale');
    expect(check({ order: { version: 4, returnStatus: 'received' } })).toBe('stale');
    expect(check({ order: { version: 3, returnStatus: 'closed' } })).toBe('stale');
  });

  it('refuses when the server no longer says a restock is open', () => {
    expect(check({ position: { ...POSITION, restockOpen: false } })).toBe('closed');
  });

  it('refuses when the line was restocked, its cap changed or it is gone', () => {
    const restocked = buildReturnPositionLine({ orderItemId: LINE_ID, restockedQuantity: 1 });
    const smaller = buildReturnPositionLine({ orderItemId: LINE_ID, deductedQuantity: 1 });
    const other = buildReturnPositionLine({ orderItemId: SECOND_LINE_ID });
    expect(check({ position: { ...POSITION, lines: [restocked] } })).toBe('lineChanged');
    expect(check({ position: { ...POSITION, lines: [smaller] } })).toBe('lineChanged');
    expect(check({ position: { ...POSITION, lines: [other] } })).toBe('lineChanged');
  });

  it('refuses a sent payload that differs from the review, an empty review or an out-of-range quantity', () => {
    expect(check({ sent: [{ orderItemId: LINE_ID, quantity: 2 }] })).toBe('lineChanged');
    expect(check({ sent: [...SENT, { orderItemId: SECOND_LINE_ID, quantity: 1 }] })).toBe(
      'lineChanged'
    );
    expect(check({ reviewed: [], sent: [] })).toBe('lineChanged');
    expect(
      check({
        reviewed: [{ orderItemId: LINE_ID, quantity: 3, cap: 2 }],
        sent: [{ orderItemId: LINE_ID, quantity: 3 }],
      })
    ).toBe('lineChanged');
    expect(
      check({
        reviewed: [{ orderItemId: LINE_ID, quantity: 0, cap: 2 }],
        sent: [{ orderItemId: LINE_ID, quantity: 0 }],
      })
    ).toBe('lineChanged');
  });
});
