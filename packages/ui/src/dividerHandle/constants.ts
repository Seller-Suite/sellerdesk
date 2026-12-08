// Outer 44 pt hit area; the focus ring is drawn as its border so the keyboard focus stays visible on web.
export const DIVIDER_HANDLE_HIT_CLASSES =
  'size-11 items-center justify-center rounded-full border-2 border-transparent focus:border-ring';

// Visible 32 pt circle centred inside the hit area, with the chevron on top.
export const DIVIDER_HANDLE_VISUAL_CLASSES =
  'size-8 items-center justify-center rounded-full border border-input bg-card';

// Chevron size in points, which keeps the glyph inside the 32 pt circle.
export const DIVIDER_HANDLE_ICON_SIZE = 16;

// Default accessible name while the customer panel is open, where the action hides it.
export const DIVIDER_HANDLE_DEFAULT_HIDE_LABEL = 'Hide customer details';

// Default accessible name while the customer panel is closed, where the action shows it.
export const DIVIDER_HANDLE_DEFAULT_SHOW_LABEL = 'Show customer details';
