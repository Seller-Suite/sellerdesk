// Row shell: at least 44 pt tall (min-h-11), with a transparent border that shows a focus ring on web without shifting layout.
export const LIST_ROW_CLASSES =
  'min-h-11 flex-row items-center gap-3 rounded-lg border border-transparent px-4 py-3 focus:border-ring';

// Surface of the selected row.
export const LIST_ROW_SELECTED_CLASSES = 'bg-accent';

// Leading and trailing slots keep their natural width and do not shrink under a long title.
export const LIST_ROW_SLOT_CLASSES = 'shrink-0';

// Trailing slot stacks its contents (for example a time above a badge) at the end of the row.
export const LIST_ROW_TRAILING_CLASSES = 'shrink-0 items-end gap-1';

// Text column that takes the remaining width; min-w-0 lets its lines truncate.
export const LIST_ROW_TEXT_CLASSES = 'min-w-0 flex-1 gap-0.5';
