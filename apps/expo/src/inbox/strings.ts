// User-facing copy of the inbox screens; every string the inbox shows lives here so the wording is reviewed in one place.
export const inboxStrings = {
  screenTitle: 'Inbox',
  screenSubtitle: 'All your customer conversations',
  connectHeading: 'Connect your first channel',
  connectSubheading: 'Bring your customer messages into one inbox.',
  connectLabel: 'Connect',
  channelWhatsapp: 'WhatsApp',
  channelInstagram: 'Instagram',
  channelMessenger: 'Messenger',
  connectComingSoon: (channelName: string) => `Connecting ${channelName} is coming soon.`,
} as const;
