// Duration of the slide-in in milliseconds; closing is immediate, so no exit animation has to finish first.
export const SHEET_SLIDE_DURATION_MS = 220;

// Largest share of the window height the whole sheet may take; taller content scrolls inside the sheet body.
export const BOTTOM_SHEET_MAX_HEIGHT_RATIO = 0.9;

// Dimmed scrim behind the sheet; pressing it closes the sheet.
export const BOTTOM_SHEET_BACKDROP_CLASSES = 'absolute inset-0 bg-overlay';

// Sheet surface: full width on phones, a fixed-width column from the lg breakpoint, with rounded top corners.
export const BOTTOM_SHEET_SURFACE_CLASSES =
  'w-full overflow-hidden rounded-t-lg border-t border-border bg-card shadow-md lg:max-w-xl lg:self-center';

// Grab handle at the top of the sheet; decorative, so it carries no accessible label.
export const BOTTOM_SHEET_HANDLE_WRAPPER_CLASSES = 'items-center pt-2';
export const BOTTOM_SHEET_HANDLE_CLASSES = 'h-1 w-10 rounded-full bg-input';

// Padding around the sheet content, below the header.
export const BOTTOM_SHEET_CONTENT_CLASSES = 'px-4 pb-4 pt-3 lg:px-6';
