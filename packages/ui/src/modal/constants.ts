// Frame around the dialog on narrow layouts: the dialog fills the whole screen.
export const MODAL_NARROW_FRAME_CLASSES = 'flex-1';

// Frame on wide layouts: the dialog is centred with padding around it.
export const MODAL_WIDE_FRAME_CLASSES = 'flex-1 items-center justify-center p-6';

// Dialog surface on narrow layouts: full screen, square corners and no border.
export const MODAL_NARROW_DIALOG_CLASSES = 'flex-1 w-full overflow-hidden bg-card';

// Dialog surface on wide layouts: a bordered, rounded card no wider than max-w-2xl and no taller than its frame.
export const MODAL_WIDE_DIALOG_CLASSES =
  'max-h-full w-full max-w-2xl overflow-hidden rounded-lg border border-border bg-card shadow-md';

// Dimmed scrim behind the dialog; pressing it closes the modal.
export const MODAL_BACKDROP_CLASSES = 'absolute inset-0 bg-overlay';

// Scrollable middle section; flex-1 lets it take the height left between the header and footer.
export const MODAL_BODY_CLASSES = 'flex-1';

// Padding and stacking inside the scrollable body.
export const MODAL_BODY_CONTENT_CLASSES = 'gap-4 p-4 lg:p-6';

// Sticky footer row for actions; it sits outside the scroll area, so it stays visible.
export const MODAL_FOOTER_CLASSES =
  'flex-row flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-3 lg:px-6';
