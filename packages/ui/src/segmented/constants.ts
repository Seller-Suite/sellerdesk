// Counts above this value show as the overflow label instead of the exact number.
export const SEGMENTED_BADGE_MAX_COUNT = 99;

// Label shown in the count badge when the count is above SEGMENTED_BADGE_MAX_COUNT.
export const SEGMENTED_BADGE_OVERFLOW_LABEL = '99+';

// Track behind the tabs: a muted rounded surface with a 4 pt inset.
export const SEGMENTED_TRACK_CLASSES = 'flex-row gap-1 rounded-full bg-muted p-1';

// Each tab is at least 44 pt tall (min-h-11) and takes an equal share of the track; the transparent border keeps a focus ring from shifting layout.
export const SEGMENTED_TAB_CLASSES =
  'min-h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full border border-transparent px-3 focus:border-ring';

// Surface of the selected tab.
export const SEGMENTED_SELECTED_TAB_CLASSES = 'bg-accent';

// Text colour of the selected and unselected tab labels.
export const SEGMENTED_LABEL_CLASSES = {
  selected: 'text-primary',
  unselected: 'text-muted-foreground',
} as const;

// Count badge: a small pill that grows with the digits it holds.
export const SEGMENTED_BADGE_CLASSES =
  'h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5';
