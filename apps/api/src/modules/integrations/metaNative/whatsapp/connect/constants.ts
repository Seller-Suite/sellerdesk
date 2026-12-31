/** Webhook fields that must be subscribed before a channel can be connected. */
export const REQUIRED_SUBSCRIPTION_FIELDS = ['messages'] as const;

/** Extra field a Coexistence number must also be subscribed to so app replies arrive (docs/unified-inbox/03 §B9). */
export const COEXISTENCE_SUBSCRIPTION_FIELD = 'smb_message_echoes';

/** Quality ratings that mark a number as at risk (docs/unified-inbox/03 W15). */
export const RISK_QUALITY_RATINGS: readonly string[] = ['YELLOW', 'RED'];

/** Provider statuses that mark a number as unusable (docs/unified-inbox/03 W15). */
export const RISK_PROVIDER_STATUSES: readonly string[] = [
  'BANNED',
  'RESTRICTED',
  'RATE_LIMITED',
  'FLAGGED',
  'DISCONNECTED',
  'DELETED',
];

/** Safe `status_reason` values written on the channel row when readiness fails. */
export const NOT_READY_REASONS = {
  subscriptionMissing: 'subscription_missing',
  qualityRisk: 'quality_risk',
  statusRisk: 'status_risk',
  providerTimeout: 'provider_timeout',
} as const;

/** Display name given to a channel until the provider's verified name is known. */
export const FALLBACK_CHANNEL_NAME = 'WhatsApp';

/** Longest display name the channel row accepts. */
export const CHANNEL_NAME_MAX_LENGTH = 120;

export const SETUP_PATH = '/connect/whatsapp';
export const RETURN_PATH = '/connect/return';
