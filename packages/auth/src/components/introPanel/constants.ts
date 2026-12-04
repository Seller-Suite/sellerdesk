// Frame for the composed artwork: surface card with a 14px radius and 8px padding, no border or shadow.
export const ARTWORK_FRAME_CLASSES = 'gap-3 rounded-md bg-surface p-2';

// One window dot.
export const ARTWORK_DOT_CLASSES = 'size-2 rounded-full bg-border';

// Caption bar in the inbox preview.
export const ARTWORK_CAPTION_BAR_CLASSES = 'h-2 w-1/2 rounded-full bg-border';

// Inbox conversation rows: each row's title bar is a different length so the list looks real.
export const ARTWORK_INBOX_ROWS = [
  { titleClass: 'h-2 w-2/3 rounded-full bg-surface-muted' },
  { titleClass: 'h-2 w-1/2 rounded-full bg-surface-muted' },
  { titleClass: 'h-2 w-3/4 rounded-full bg-surface-muted' },
] as const;
