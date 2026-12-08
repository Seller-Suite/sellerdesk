// Key name the browser reports for Escape; web overlays close on it, while native closes through the back request.
export const OVERLAY_ESCAPE_KEY = 'Escape';

// Body overflow value that stops the page behind an open overlay from scrolling on web.
export const OVERLAY_SCROLL_LOCK_OVERFLOW = 'hidden';

// Starting downward offset in points for a sheet before its height is measured; large enough to keep it off-screen.
export const OVERLAY_FALLBACK_SLIDE_OFFSET = 1000;

// Shared header row: title on the left and the 44 pt close button on the right, with a divider below.
export const OVERLAY_HEADER_CLASSES =
  'flex-row items-center gap-3 border-b border-border px-4 py-3 lg:px-6';
