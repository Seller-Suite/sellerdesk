import { NAV_BADGE_MAX_COUNT, NAV_BADGE_OVERFLOW_LABEL } from './constants';

// Reports whether a tab should show a count badge; zero and negative counts show nothing.
export function shouldShowBadge(badgeCount: number | undefined): boolean {
  return badgeCount !== undefined && badgeCount > 0;
}

// Formats a count for a badge: the number as text up to 99, then the overflow label.
export function formatBadgeCount(badgeCount: number): string {
  return badgeCount > NAV_BADGE_MAX_COUNT ? NAV_BADGE_OVERFLOW_LABEL : String(badgeCount);
}
