import type { SkeletonHeight, SkeletonRadius, SkeletonWidth } from './types';

// Width classes per placeholder width, using the fractions and spacing scale.
export const SKELETON_WIDTH_CLASSES: Record<SkeletonWidth, string> = {
  full: 'w-full',
  threeQuarters: 'w-3/4',
  twoThirds: 'w-2/3',
  half: 'w-1/2',
  third: 'w-1/3',
  block: 'w-10',
};

// Height classes per placeholder height, matching the caption, body, title and block line heights.
export const SKELETON_HEIGHT_CLASSES: Record<SkeletonHeight, string> = {
  caption: 'h-3',
  body: 'h-4',
  title: 'h-6',
  block: 'h-10',
};

// Corner radius classes per placeholder radius.
export const SKELETON_RADIUS_CLASSES: Record<SkeletonRadius, string> = {
  sm: 'rounded-sm',
  md: 'rounded-md',
  full: 'rounded-full',
};

// Base fill for every placeholder block: the muted surface, which stays visible on the card and background.
export const SKELETON_BASE_CLASSES = 'bg-muted';

// Opacity range of the pulse; the block rests at full strength when motion is reduced.
export const SKELETON_PULSE_MIN_OPACITY = 0.5;
export const SKELETON_PULSE_MAX_OPACITY = 1;

// Duration of each half of the pulse cycle in milliseconds.
export const SKELETON_PULSE_HALF_CYCLE_MS = 800;

// Accessible name announced for a loading row unless the caller supplies another.
export const SKELETON_ROW_DEFAULT_LABEL = 'Loading';
