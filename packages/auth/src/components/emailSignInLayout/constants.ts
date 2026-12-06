/** Gradient behind the SellerDesk bag mark in the wordmark; the AUTH 2.0 frames draw it as an image, so it has no theme token. */
export const BRAND_GRADIENT = ['#a45cfa', '#5327db'] as const;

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

/** Channels listed on the dark illustration's future channels strip. */
export const FUTURE_CHANNELS = ['Telegram', 'Email', 'SMS', 'Web chat'] as const;

/** Icon shown beside each future channel label. */
export const FUTURE_CHANNEL_ICONS = {
  Telegram: 'send',
  Email: 'mail',
  SMS: 'messageCircle',
  'Web chat': 'messageCircle',
} as const;
