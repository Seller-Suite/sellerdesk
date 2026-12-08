import type { PlatformOSType } from 'react-native';

import { SEGMENTED_BADGE_MAX_COUNT, SEGMENTED_BADGE_OVERFLOW_LABEL } from './constants';

// Formats a count for the badge: the exact number up to 99, then "99+".
export function formatTabCount(count: number): string {
  return count > SEGMENTED_BADGE_MAX_COUNT ? SEGMENTED_BADGE_OVERFLOW_LABEL : String(count);
}

// Returns the roving tabindex: web gives the selected tab 0 and the others -1; native sets no tabIndex, because RN maps -1 to focusable=false on Android.
export function resolveTabIndex(platform: PlatformOSType, isSelected: boolean): 0 | -1 | undefined {
  if (platform !== 'web') return undefined;

  return isSelected ? 0 : -1;
}

// Returns the tab index an arrow, Home or End key moves to, wrapping at both ends; null for any other key.
export function resolveNextTabIndex(
  key: string,
  currentIndex: number,
  tabCount: number
): number | null {
  if (tabCount === 0) return null;

  const lastIndex = tabCount - 1;

  switch (key) {
    case 'ArrowLeft':
      return currentIndex === 0 ? lastIndex : currentIndex - 1;
    case 'ArrowRight':
      return currentIndex === lastIndex ? 0 : currentIndex + 1;
    case 'Home':
      return 0;
    case 'End':
      return lastIndex;
    default:
      return null;
  }
}

// Builds a tab's accessible name: the label, followed by the exact count when one is given.
export function buildTabAccessibleLabel(label: string, count?: number): string {
  return count === undefined ? label : `${label}, ${count}`;
}
