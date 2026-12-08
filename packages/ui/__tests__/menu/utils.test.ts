import { isMenuSpaceKey, resolveMenuFocusIndex } from '../../src/menu/utils';

describe('menu utils', () => {
  it('moves down and up one action at a time', () => {
    expect(resolveMenuFocusIndex('ArrowDown', 0, 3)).toBe(1);
    expect(resolveMenuFocusIndex('ArrowUp', 2, 3)).toBe(1);
  });

  it('wraps from the last action to the first and from the first to the last', () => {
    expect(resolveMenuFocusIndex('ArrowDown', 2, 3)).toBe(0);
    expect(resolveMenuFocusIndex('ArrowUp', 0, 3)).toBe(2);
  });

  it('jumps to the first action on Home and the last on End', () => {
    expect(resolveMenuFocusIndex('Home', 2, 3)).toBe(0);
    expect(resolveMenuFocusIndex('End', 0, 3)).toBe(2);
  });

  it('returns null for keys that do not move focus, and for an empty menu', () => {
    expect(resolveMenuFocusIndex('Enter', 0, 3)).toBeNull();
    expect(resolveMenuFocusIndex('ArrowLeft', 0, 3)).toBeNull();
    expect(resolveMenuFocusIndex('ArrowDown', 0, 0)).toBeNull();
  });

  it('recognises the space key in both spellings the browser reports', () => {
    expect(isMenuSpaceKey(' ')).toBe(true);
    expect(isMenuSpaceKey('Spacebar')).toBe(true);
    expect(isMenuSpaceKey('Enter')).toBe(false);
  });
});
