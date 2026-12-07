/** Curved corner outlines from the AUTH 2.0 frames; the web outlines are the small corners, the native ones the larger sweeps. */
export const CORNER_PATHS = {
  webUpper: { viewBox: '0 0 166 101', path: 'M0 0H166C132 45 75 88 0 101V0Z' },
  webLower: { viewBox: '0 0 162 96', path: 'M0 0C62 12 123 55 162 96H0V0Z' },
  nativeUpper: { viewBox: '0 0 346 216', path: 'M0 0H346V123C252 200 144 225 0 213V0Z' },
  nativeLower: { viewBox: '0 0 218 147', path: 'M0 0C96 25 172 77 218 147H0V0Z' },
} as const;

/** Sample conversations drawn in the illustration; static artwork, not live inbox data. */
export const PREVIEW_CONVERSATIONS = [
  {
    name: 'Priya Sharma',
    initials: 'PS',
    message: 'Do you have this kurta in size M?',
    time: '10:24 AM',
    unread: true,
  },
  {
    name: 'Rohit Verma',
    initials: 'RV',
    message: 'When will my order be shipped?',
    time: '9:56 AM',
    unread: false,
  },
] as const;

/**
 * Lines that join the three channel tiles to the inbox card: the outer tiles bend in towards the centre and
 * the Instagram tile drops straight down to the arrow. Copied from the Figma "Channels converge to inbox" vector.
 */
export const CONNECTOR_PATH =
  'M0.75 0C0.75 34.5 0.75 31.5 119.25 31.5M119.25 31.5C237.75 31.5 237.75 34.5 237.75 0M119.25 57V0M126.75 49.5L119.25 57L111.75 49.5';
export const CONNECTOR_VIEWBOX = '0 0 238.5 58.0607';
export const CONNECTOR_SIZE = { width: 238.5, height: 58 } as const;
