// Largest count shown in a badge; anything above it reads as the overflow label.
export const NAV_BADGE_MAX_COUNT = 99;

// Label shown in a badge whose count is above NAV_BADGE_MAX_COUNT.
export const NAV_BADGE_OVERFLOW_LABEL = '99+';

// Floating pill that holds the tabs: a rounded card with a border and a medium shadow.
export const NAV_CONTAINER_CLASSES =
  'flex-row items-center justify-around gap-1 rounded-full border border-border bg-card p-1 shadow-md';

// Outer wrapper that keeps the pill inset from the screen edges and lifts it above the bottom inset.
export const NAV_WRAPPER_CLASSES = 'px-4';

// Spacing between the pill and the bottom edge, added to the safe-area inset.
export const NAV_BOTTOM_SPACING_CLASSES = 'mb-3';

// One tab: at least 44 pt tall and wide, filling its share of the pill.
export const NAV_TAB_CLASSES =
  'min-h-11 min-w-11 flex-1 items-center justify-center gap-0.5 rounded-full px-2 py-1';

// Selected tab surface, the accent colour used for selected surfaces.
export const NAV_TAB_SELECTED_CLASSES = 'bg-accent';

// Count badge pinned to the top-right corner of its tab.
export const NAV_BADGE_CLASSES =
  'absolute right-1 top-0 min-h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1';
