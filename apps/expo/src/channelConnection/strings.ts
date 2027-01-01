// User-facing copy of the channel-connection page; every string lives here so the wording is reviewed in one place.
export const channelConnectionStrings = {
  title: 'Channels',
  intro:
    'Connect WhatsApp or Instagram so customer messages reach one inbox. Connecting is not available yet.',
  notAvailable: 'New connections are not available here yet.',
  unsupported: 'Not supported yet.',
  approvalNote:
    'A live connection also needs Meta approval. SellerSet cannot check that yet, so it is never shown as approved.',
  loading: 'Loading channels',
  noAccessTitle: 'You cannot manage channels',
  noAccessBody: 'Only workspace owners and admins can connect channels or see their readiness.',
  accessUnconfirmedTitle: 'Could not confirm your access',
  accessUnconfirmedBody: 'Your access to channels could not be checked, so nothing is shown.',
  retry: 'Try again',
  unsupportedPlatformTitle: 'Channel readiness is available on the web app',
  unsupportedPlatformBody:
    'Channel readiness is currently supported on the web app. Open SellerSet on the web to check it.',
  syntheticHeading: 'Synthetic setup (test only)',
  connectPressed: 'Channel connection',
} as const;
