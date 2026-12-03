import type { TypographyVariant } from '@repo/theme';

// Complete class lists per typography variant: font family plus size and line height.
export const TEXT_VARIANT_CLASSES: Record<TypographyVariant, string> = {
  display: 'font-inter-bold text-display',
  heading: 'font-inter-bold text-heading',
  title: 'font-inter-semibold text-title',
  body: 'font-inter text-body',
  bodyCompact: 'font-inter text-body-compact',
  label: 'font-inter-semibold text-label',
  labelLarge: 'font-inter-semibold text-label-large',
  caption: 'font-inter text-caption',
};

// Default colour applied only when the caller does not supply a text colour class.
export const TEXT_DEFAULT_COLOR_CLASS = 'text-foreground';

// Every text colour utility; a className containing one of these suppresses the default colour.
export const TEXT_COLOR_CLASSES: readonly string[] = [
  'text-foreground',
  'text-muted',
  'text-primary',
  'text-on-primary',
  'text-success',
  'text-warning',
  'text-danger',
];
