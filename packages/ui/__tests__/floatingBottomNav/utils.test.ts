import { formatBadgeCount, shouldShowBadge } from '../../src/floatingBottomNav/utils';

describe('floating bottom nav badge helpers', () => {
  it('shows a badge only for a count above zero', () => {
    expect(shouldShowBadge(undefined)).toBe(false);
    expect(shouldShowBadge(0)).toBe(false);
    expect(shouldShowBadge(1)).toBe(true);
  });

  it('formats counts up to 99 as numbers and anything above as 99+', () => {
    expect(formatBadgeCount(1)).toBe('1');
    expect(formatBadgeCount(99)).toBe('99');
    expect(formatBadgeCount(100)).toBe('99+');
  });
});
