// Body overflow value that stops the page behind an open overlay from scrolling on web.
export const OVERLAY_SCROLL_LOCK_OVERFLOW = 'hidden';

// Web focus props for a scrim: out of the tab order, since react-native-web forces tabIndex 0 on a Pressable and ignores focusable={false}.
export const OVERLAY_SCRIM_FOCUS_PROPS = { tabIndex: -1 } as const;

// Starting downward offset in points for a sheet before its height is measured; large enough to keep it off-screen.
export const OVERLAY_FALLBACK_SLIDE_OFFSET = 1000;

// Shared header row: title on the left and the 44 pt close button on the right, with a divider below.
export const OVERLAY_HEADER_CLASSES =
  'flex-row items-center gap-3 border-b border-border px-4 py-3 lg:px-6';
