// Row layout: the box sits at the top of the label, with a 12px gap.
export const CHECKBOX_ROW_CLASSES = 'flex-row items-start gap-3';

// A standalone toggle needs its own touch target because hit slop cannot reach outside the row.
export const CHECKBOX_TOGGLE_CLASSES = 'min-h-12 min-w-12 items-start';

// 20px square box shared by checked and unchecked states.
export const CHECKBOX_BOX_BASE_CLASSES = 'size-5 items-center justify-center rounded-sm border';

// Box colours per state; the border colour is chosen once per state, never stacked.
export const CHECKBOX_CHECKED_CLASSES = 'bg-primary border-primary';
export const CHECKBOX_UNCHECKED_CLASSES = 'bg-surface border-border';
export const CHECKBOX_INVALID_CLASSES = 'bg-surface border-danger';

// Extra touch area around the 20px box: 20px plus 14px on each side gives the 48px touch target.
export const CHECKBOX_HIT_SLOP = { top: 14, bottom: 14, left: 14, right: 14 };
