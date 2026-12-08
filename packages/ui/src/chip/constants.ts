// Surface classes per chip state: the selected chip uses the lavender selected surface and the primary edge.
export const CHIP_SURFACE_CLASSES = {
  idle: 'border-border bg-card',
  selected: 'border-primary bg-accent',
} as const;

// Label colour per chip state; the text colour class stops the Text primitive from adding its default colour.
export const CHIP_LABEL_CLASSES = {
  idle: 'text-foreground',
  selected: 'text-primary',
} as const;

// An interactive chip is at least 44pt tall, so its label and remove targets meet the touch-target minimum.
export const CHIP_INTERACTIVE_CLASSES = 'min-h-11';

// The label toggle is at least 44 pt tall and wide, so a short label still meets the touch-target minimum.
export const CHIP_TOGGLE_CLASSES = 'min-h-11 min-w-11 justify-center';

// A display-only chip has a small vertical inset and no minimum height.
export const CHIP_STATIC_CLASSES = 'py-1';

// Label padding; the remove control takes the right edge, so the label only needs left padding when it is present.
export const CHIP_LABEL_PADDING_CLASSES = {
  withRemove: 'pl-3',
  withoutRemove: 'px-3',
} as const;

// Prefix for the default accessible name of the remove control, followed by the chip label.
export const CHIP_REMOVE_LABEL_PREFIX = 'Remove ';
