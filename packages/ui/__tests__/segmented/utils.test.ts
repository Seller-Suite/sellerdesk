import {
  buildTabAccessibleLabel,
  formatTabCount,
  resolveNextTabIndex,
  resolveTabIndex,
} from '../../src/segmented/utils';

describe('formatTabCount', () => {
  it('shows the exact count up to 99', () => {
    expect(formatTabCount(1)).toBe('1');
    expect(formatTabCount(99)).toBe('99');
  });

  it('shows 99+ above 99', () => {
    expect(formatTabCount(100)).toBe('99+');
    expect(formatTabCount(1200)).toBe('99+');
  });
});

describe('resolveTabIndex', () => {
  it('gives the selected tab 0 and the others -1 on web', () => {
    expect(resolveTabIndex('web', true)).toBe(0);
    expect(resolveTabIndex('web', false)).toBe(-1);
  });

  it('sets no tabIndex on native platforms', () => {
    expect(resolveTabIndex('ios', true)).toBeUndefined();
    expect(resolveTabIndex('android', false)).toBeUndefined();
  });
});

describe('resolveNextTabIndex', () => {
  it('moves right and left by one tab', () => {
    expect(resolveNextTabIndex('ArrowRight', 1, 4)).toBe(2);
    expect(resolveNextTabIndex('ArrowLeft', 2, 4)).toBe(1);
  });

  it('wraps from the last tab to the first and from the first to the last', () => {
    expect(resolveNextTabIndex('ArrowRight', 3, 4)).toBe(0);
    expect(resolveNextTabIndex('ArrowLeft', 0, 4)).toBe(3);
  });

  it('moves to the first tab on Home and the last on End', () => {
    expect(resolveNextTabIndex('Home', 2, 4)).toBe(0);
    expect(resolveNextTabIndex('End', 1, 4)).toBe(3);
  });

  it('returns null for keys it does not handle and for an empty list', () => {
    expect(resolveNextTabIndex('Enter', 1, 4)).toBeNull();
    expect(resolveNextTabIndex('ArrowDown', 1, 4)).toBeNull();
    expect(resolveNextTabIndex('ArrowRight', 0, 0)).toBeNull();
  });
});

describe('buildTabAccessibleLabel', () => {
  it('uses the label alone when no count is given', () => {
    expect(buildTabAccessibleLabel('All')).toBe('All');
  });

  it('appends the exact count, including zero, so screen readers hear it', () => {
    expect(buildTabAccessibleLabel('Unread', 3)).toBe('Unread, 3');
    expect(buildTabAccessibleLabel('Resolved', 0)).toBe('Resolved, 0');
    expect(buildTabAccessibleLabel('Unread', 150)).toBe('Unread, 150');
  });
});
