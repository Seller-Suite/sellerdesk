import type {
  ChannelState,
  InstagramApprovalGateId,
  InstagramApprovals,
  InstagramCapabilityState,
  InstagramChannelEvent,
  InstagramStagedIntegration,
} from './types';

// Local processing budgets, not claims about Meta's provider limits.
export const MAX_ENTRIES = 32;
export const MAX_EVENTS = 256;
export const MAX_ID_LENGTH = 32;
export const MAX_MESSAGE_ID_LENGTH = 512;
export const MAX_TEXT_LENGTH = 8192;
export const MAX_ATTACHMENTS = 16;
// Synthetic connect, receive and reply readiness (P0-17). These are local rules, not Meta limits.
export const CONNECT_STATE_TTL_MS = 60 * 60 * 1000;
export const INSTAGRAM_HANDLE_PATTERN = /^[A-Za-z0-9._]{1,30}$/;
export const INSTAGRAM_GRAPH_HOST = 'https://graph.instagram.com';
export const GRAPH_VERSION_PATTERN = /^v\d+\.\d+$/;
export const RECEIPT_SOURCE = 'instagram';
export const RATE_LIMIT_PROVIDER_CODES: readonly number[] = [4, 613];
export const AUTH_PROVIDER_CODE = 190;
export const INSTAGRAM_ADAPTER_STATUS_VERSION = 1;

export const INSTAGRAM_CAPABILITIES = {
  connect_plan: 'synthetic_verified',
  receive_text: 'synthetic_verified',
  receive_echo: 'synthetic_verified',
  receive_postback_title: 'synthetic_verified',
  receipt_routing: 'synthetic_verified',
  reply_text: 'synthetic_verified',
  receive_read: 'disabled',
  receive_unsend: 'disabled',
  receive_media: 'disabled',
  reply_media: 'disabled',
  token_refresh: 'not_implemented',
  profile_fetch: 'not_implemented',
} as const satisfies Record<string, InstagramCapabilityState>;
export const INSTAGRAM_APPROVAL_GATES: readonly InstagramApprovalGateId[] = [
  'SP-03',
  'PP-3',
  'Q-META-1',
  'Q-META-3',
  'LIVE_INTAKE_REVIEW',
];

/** Shared work this slice deliberately does not edit; each item keeps live use impossible. */
export const INSTAGRAM_STAGED_INTEGRATIONS: readonly InstagramStagedIntegration[] = [
  'webhook_route_and_verifier_instagram_not_wired',
  'drain_receives_whatsapp_receipts_only',
  'outbox_sender_whatsapp_only',
  'graph_client_targets_facebook_host',
  'diagnostics_and_readiness_owned_by_p0_25',
];

export const NOT_APPROVED: InstagramApprovals = {
  'SP-03': 'not_approved',
  'PP-3': 'not_approved',
  'Q-META-1': 'not_approved',
  'Q-META-3': 'not_approved',
  LIVE_INTAKE_REVIEW: 'not_approved',
};

export const CHANNEL_TRANSITIONS: Record<
  ChannelState,
  Partial<Record<InstagramChannelEvent, ChannelState>>
> = {
  connecting: {
    connect_succeeded: 'connected',
    connect_failed: 'error',
    disconnect: 'disconnected',
  },
  connected: {
    auth_error: 'reauthorization_required',
    token_expired: 'reauthorization_required',
    refresh_failed: 'reauthorization_required',
    disconnect: 'disconnected',
  },
  reauthorization_required: { connect_succeeded: 'connected', disconnect: 'disconnected' },
  error: { connect_succeeded: 'connected', disconnect: 'disconnected' },
  disconnected: { connect_succeeded: 'connected' },
};
