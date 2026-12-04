import type { IconButtonSize } from './types';

// Outlined circular surface shared by every icon button.
export const ICON_BUTTON_BASE_CLASSES =
  'items-center justify-center rounded-full border border-border bg-surface';

// Square size classes that keep the button circular at each size.
export const ICON_BUTTON_SIZE_CLASSES: Record<IconButtonSize, string> = {
  md: 'size-12',
  lg: 'size-14',
};
