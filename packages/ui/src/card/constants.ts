// Base surface classes for every card: gap, radius, border, background and padding from the Figma cards.
export const CARD_BASE_CLASSES = 'gap-4 rounded-lg border border-border bg-surface p-6';

// Shadow per elevation level; cards are always shadowed, elevated cards get the larger shadow.
export const CARD_SHADOW_CLASSES = {
  flat: 'shadow-sm',
  elevated: 'shadow-md',
} as const;
