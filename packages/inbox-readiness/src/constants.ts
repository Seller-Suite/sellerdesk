import type { ReadinessCheckKey, ReadinessCheckState, ReceiptErrorCode } from '@repo/contracts';

export const READINESS_STRINGS = {
  title: 'Setup readiness',
  intro:
    'A read-only view of whether messages can be received. Nothing here changes your channels.',
  refreshLabel: 'Refresh',
  retryLabel: 'Try again',
  loading: 'Checking setup',
  checksHeading: 'Readiness checks',
  receiptsHeading: 'Received events',
  breakdownHeading: 'Receipt breakdown',
  breakdownShow: 'Show receipt breakdown',
  breakdownHide: 'Hide receipt breakdown',
  breakdownScope:
    'Recorded receipts in this local snapshot only. These counts do not verify provider connections or represent a complete message history.',
  breakdownZero: '0 means no recorded receipts in that category in this snapshot.',
  breakdownSource: 'By source',
  breakdownEvent: 'By event type',
  breakdownRetrying: 'Retrying by recorded reason',
  breakdownParked: 'Parked by recorded reason',
  channelsHeading: 'Channels',
  deadHeading: 'Dead receipts',
  deadEmpty: 'No dead receipts. Every received event is either done or still retrying.',
  deadIntro:
    'These events used up their retries and were parked. Details are limited to a type and a reason.',
  oldestLabel: 'Oldest unfinished event',
  oldestNone: 'None waiting',
  lastProcessedLabel: 'Last processed',
  lastProcessedNone: 'Nothing processed yet',
  noChannels: 'No channel is connected.',
  notCheckedNote: 'Not checked: this needs a live call to Meta, which this screen never makes.',
  generatedLabel: 'Checked',
  forbiddenTitle: 'You cannot view setup readiness',
  forbiddenBody: 'Only workspace owners and admins can see this.',
  notFoundBody: 'This workspace could not be found.',
  mismatchBody: 'The response did not belong to this workspace, so it was not shown.',
  actorMismatchBody:
    'The response could not be verified for your current account, so it was not shown.',
  unavailableTitle: 'Setup readiness unavailable',
  unavailableBody: 'A verified account-bound readiness reader is not available right now.',
  unauthorizedBody: 'Sign in again to continue.',
  networkBody: 'The connection failed. Check your network and try again.',
  unknownBody: 'Something went wrong while checking setup.',
  loadErrorTitle: 'Could not check setup',
  offlineTitle: 'You are offline',
  offlineBody:
    'Setup readiness is hidden while offline so an old result cannot look current. It is checked again when you are back online.',
} as const;

/** The verdict, written so that passing local checks is never read as Meta being ready. */
export const OVERALL_LABELS = {
  attention: 'Needs attention',
  local_checks_passed: 'Local checks passed',
  ready: 'Ready to receive messages',
} as const;

/** What the verdict does not cover, by how far the Meta side was verified. */
export const PROVIDER_VERIFICATION_NOTES = {
  unverified:
    'Meta is not verified: the connection, permissions and app review were not checked, so messages may still not arrive.',
  partial:
    'Meta is only partly verified: some connection, permission or review checks were not run.',
  verified: 'Meta checks were verified.',
} as const;

export const CHECK_LABELS: Record<ReadinessCheckKey, { title: string; detail: string }> = {
  webhookVerifyToken: {
    title: 'Webhook verification',
    detail: 'The token Meta uses to verify the webhook is configured.',
  },
  appSecret: {
    title: 'Signature verification',
    detail: 'The app secret that proves a webhook really came from Meta is configured.',
  },
  secretsEncryption: {
    title: 'Token storage',
    detail: 'The encryption key that protects channel tokens is configured.',
  },
  receiveLoop: {
    title: 'Receive processing',
    detail: 'The background processor that turns received events into messages is on.',
  },
  channelConnected: {
    title: 'Connected channel',
    detail: 'At least one channel is connected.',
  },
  receiptBacklog: {
    title: 'No stuck events',
    detail: 'No received event has been waiting unusually long.',
  },
  deadReceipts: {
    title: 'No dead receipts',
    detail: 'No received event has been parked after repeated failures.',
  },
  providerPermissions: {
    title: 'Meta permissions',
    detail: 'The permissions granted to the SellerDesk app in Meta.',
  },
  appReview: {
    title: 'Meta app review',
    detail: 'Whether the SellerDesk app is approved for live use.',
  },
};

export const STATE_LABELS: Record<ReadinessCheckState, string> = {
  ok: 'Ready',
  attention: 'Needs attention',
  not_checked: 'Not checked',
};

export const STATE_TEXT_CLASSES: Record<ReadinessCheckState, string> = {
  ok: 'text-success',
  attention: 'text-destructive',
  not_checked: 'text-muted-foreground',
};

export const ERROR_CODE_LABELS: Record<ReceiptErrorCode, string> = {
  invalid_receipt: 'Event could not be read',
  lease_expired: 'Processing stopped part-way',
  status_held: 'Waiting for a message that never arrived',
  identity_held: 'Waiting for a customer to be identified',
  other: 'Other failure',
};

/** Neutral labels for counts of recorded reasons, not causal or provider-delivery claims. */
export const BREAKDOWN_ERROR_LABELS: Record<ReceiptErrorCode, string> = {
  invalid_receipt: 'Event could not be read',
  lease_expired: 'Processing lease expired',
  status_held: 'Waiting for message match',
  identity_held: 'Waiting for customer identity',
  other: 'Other recorded reason',
};

export const RECEIPT_STATUS_LABELS = {
  pending: 'Waiting',
  processing: 'Processing',
  done: 'Done',
  failed: 'Retrying',
  dead: 'Dead',
} as const;

export const EVENT_TYPE_LABELS = {
  inbound_message: 'Customer message',
  echo_message: 'Message sent from the phone',
  message_status: 'Delivery update',
} as const;

export const SOURCE_LABELS = { whatsapp: 'WhatsApp', instagram: 'Instagram' } as const;

export const CHANNEL_STATUS_LABELS = {
  connecting: 'Connecting',
  connected: 'Connected',
  reauthorization_required: 'Reconnect needed',
  disconnected: 'Disconnected',
  error: 'Error',
} as const;

/** The permission that unlocks this screen, matching the server's gate. */
export const READINESS_PERMISSION = 'channels.manage';
