// User-facing copy of the attachment tray; every string it shows lives here so the wording is reviewed in one place.
export const ATTACHMENT_TRAY_STRINGS = {
  label: 'Attachments',
  privacyNotice: 'Private to this workspace. A link is made only when you open a file.',
  empty: 'No attachments.',
  openLabel: 'Open',
  openAccessibilityLabel: (name: string) => `Open ${name}`,
  retryLabel: 'Retry',
  retryAccessibilityLabel: (name: string) => `Retry opening ${name}`,
  opening: 'Opening…',
  opened: 'Opened.',
  copyNotices: {
    pending: 'Still copying',
    failed: 'Copy failed',
    expired: 'No longer available',
  },
  failures: {
    denied: 'You do not have permission to open this attachment.',
    notFound: 'This attachment is no longer available.',
    unavailable: 'This attachment could not be opened. Try again.',
    network: 'Check your connection and try again.',
    mismatch: 'The server answered for a different attachment, so nothing was opened. Try again.',
  },
} as const;
