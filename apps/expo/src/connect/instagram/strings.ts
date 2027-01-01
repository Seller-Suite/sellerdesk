import type { ConnectFailureReason } from '@repo/contracts';

// User-facing copy of the Instagram connection card; the wording is reviewed in one place.
export const instagramConnectStrings = {
  title: 'Connect Instagram',
  subtitle: 'Link your Instagram professional account to your SellerDesk inbox.',
  stagedNote: 'Staged preview only. No Instagram account is connected and nothing is sent.',
  notEnabled: 'Instagram connection is not available yet.',
  unavailable: 'Instagram setup is not available right now. Try again later from SellerDesk.',
  deniedTitle: 'You cannot connect Instagram',
  deniedBody: 'Ask an owner or admin of this workspace to connect Instagram.',
  noAccess: 'This visit no longer has access. Return to SellerDesk and sign in again.',
  connected: 'Instagram is connected.',
  connecting: 'Instagram is being connected. Check the status in a moment.',
  disconnected: 'Instagram is disconnected. Messages will not arrive or send until you reconnect.',
  reauthorizationRequired:
    'Instagram needs to be reconnected. Messages will not arrive or send until you do.',
  channelError: 'Instagram has a connection problem. Reconnect to receive and reply again.',
  reconnectHint: 'Reconnect with the same Instagram account that is already linked.',
  start: 'Connect Instagram',
  reconnect: 'Reconnect Instagram',
  startAgain: 'Start another attempt',
  checkStatus: 'Check setup status',
  starting: 'Starting…',
  checking: 'Checking…',
  waiting: 'Finish connecting in the Instagram window, then check the status here.',
  startUnconfirmed:
    'We could not confirm that setup started, and it may have reached SellerDesk. Open SellerDesk to check before trying again.',
  checkOffline:
    'We could not reach SellerDesk to check the status. Check your connection and try again.',
  checkFailed: 'We could not read the status right now. Try again.',
  checkInvalid: 'The status response could not be trusted, so it was not shown.',
  attemptOpen: 'Waiting for you to finish in the Instagram window.',
  attemptCalling: 'Instagram is confirming the connection.',
  attemptUnknown: 'We are still confirming the connection. Check again shortly.',
  attemptCompleted: 'Setup finished. This describes the attempt, not the channel’s present health.',
  attemptCancelled: 'Setup was cancelled. Nothing was connected.',
  attemptExpired: 'The setup link expired. Nothing was connected.',
  attemptFailed: 'Instagram could not finish connecting. Nothing was connected.',
} as const;

/** Copy for each safe failure reason the server can record; never a provider message. */
export const failureReasonStrings: Record<ConnectFailureReason, string> = {
  provider_rejected: 'Instagram declined the connection. Nothing was connected.',
  provider_timeout: 'Instagram took too long to answer. Nothing was connected.',
  wrong_account:
    'That is a different Instagram account from the one already linked. Nothing was changed.',
  not_ready: 'Instagram connection is not ready yet. Try again later.',
  forbidden: 'You do not have permission to connect Instagram.',
  provider_unconfirmed: 'Instagram did not confirm the connection, so we cannot tell if it worked.',
  superseded: 'A newer setup attempt replaced this one.',
};
