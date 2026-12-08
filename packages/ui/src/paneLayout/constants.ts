// Pane widths in points, as spacing-scale classes (the scale is 4 pt per unit).
// List 390 pt, customer aside 330 pt, thread at least 480 pt in the design notes (04-frontend.md section 3).
// These are provisional and need design sign-off (Q-FE-8); change them here only.
export const PANE_LIST_WIDTH_CLASSES = 'w-97.5 shrink-0 border-r border-border';

// Customer aside, shown only when open on wide layouts.
export const PANE_ASIDE_WIDTH_CLASSES = 'w-82.5 shrink-0 border-l border-border';

// Detail pane takes the remaining width; min-w-0 lets it shrink, so the 480 pt thread minimum is a design target, not a hard floor.
export const PANE_DETAIL_CLASSES = 'min-w-0 flex-1';

// Root of the wide, multi-pane layout.
export const PANE_WIDE_ROOT_CLASSES = 'flex-1 flex-row bg-background';

// Root of the narrow layout, which shows one pane at a time.
export const PANE_NARROW_ROOT_CLASSES = 'flex-1 bg-background';
