// Returns the action index that an arrow, Home or End key moves focus to, wrapping at both ends; null for other keys or an empty menu.
export function resolveMenuFocusIndex(
  key: string,
  currentIndex: number,
  itemCount: number
): number | null {
  if (itemCount === 0) return null;

  const lastIndex = itemCount - 1;

  switch (key) {
    case 'ArrowDown':
      return currentIndex === lastIndex ? 0 : currentIndex + 1;
    case 'ArrowUp':
      return currentIndex === 0 ? lastIndex : currentIndex - 1;
    case 'Home':
      return 0;
    case 'End':
      return lastIndex;
    default:
      return null;
  }
}

// Reports whether a keydown is the space bar, under either name the browser uses for it.
export function isMenuSpaceKey(key: string): boolean {
  return key === ' ' || key === 'Spacebar';
}
