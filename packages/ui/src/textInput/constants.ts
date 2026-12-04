// Base input classes: 48px minimum height, 8px radius, surface fill, 16px horizontal and 12px vertical padding.
// Border colour is chosen per state in TEXT_INPUT_VALID_CLASSES or TEXT_INPUT_INVALID_CLASSES, never stacked.
export const TEXT_INPUT_BASE_CLASSES =
  'min-h-12 rounded-sm border bg-surface px-4 py-3 font-inter text-body text-foreground placeholder:text-muted';

// Valid state: neutral border that turns to the focus colour on focus.
export const TEXT_INPUT_VALID_CLASSES = 'border-border focus:border-focus';

// Invalid state: danger border, kept in the danger colour when focused.
export const TEXT_INPUT_INVALID_CLASSES = 'border-danger focus:border-danger';

// Disabled (non-editable) state: dimmed so it reads as unavailable.
export const TEXT_INPUT_DISABLED_CLASSES = 'opacity-60';
