import type { ProviderEvent } from '../../../inbox/provider/providerEvents';
import type { INSTAGRAM_CAPABILITIES } from './constants';
import type { CHANNEL_STATES, INBOX_CHANNEL_TYPES, SendFailureCode } from '@repo/contracts';

export type ChannelState = (typeof CHANNEL_STATES)[number];
export type ChannelType = (typeof INBOX_CHANNEL_TYPES)[number];

/** Channel registry row the receipt mapper may route on; tenant keys come only from here. */
export type InstagramChannelRoute = {
  id: string;
  workspaceId: string;
  type: ChannelType;
  providerIdentityRef: string;
  status: ChannelState;
};

export type InstagramConnectAttempt = {
  id: string;
  workspaceId: string;
  memberId: string;
  createdAt: Date;
  usedAt: Date | null;
};
export type InstagramConnectClaim = { workspaceId: string; memberId: string };
export type InstagramAccount = { id: string; handle: string };
export type InstagramConnectFailure =
  | 'invalid_attempt'
  | 'expired'
  | 'already_used'
  | 'wrong_workspace'
  | 'wrong_member'
  | 'invalid_account'
  | 'wrong_account';
export type InstagramConnectPlan =
  | {
      ok: true;
      action: 'create' | 'reconnect';
      channel: {
        type: 'instagram';
        providerIdentityRef: string;
        handle: string;
        status: 'connected';
        statusReason: null;
      };
    }
  | { ok: false; reason: InstagramConnectFailure };
export type InstagramChannelEvent =
  | 'connect_succeeded'
  | 'connect_failed'
  | 'auth_error'
  | 'token_expired'
  | 'refresh_failed'
  | 'disconnect';

export type InstagramReceiptRow = {
  workspaceId: string;
  channelId: string;
  source: 'instagram';
  providerEventRef: string;
  eventType: ProviderEvent['payload']['type'];
  payloadRedacted: ProviderEvent['payload'];
  idempotencyKey: string;
};
export type InstagramReceiptDrop = 'unknown_channel' | 'channel_disconnected';
export type InstagramReceiptPlan = {
  rows: InstagramReceiptRow[];
  dropped: InstagramReceiptDrop[];
  ignored: string[];
};
export type InstagramReceiptResult =
  | { ok: true; plan: InstagramReceiptPlan }
  | { ok: false; reason: 'bad_signature' | 'invalid_json' | 'unsupported_event' };

export type InstagramSendInput = {
  accountId: string;
  recipientId: string;
  token: string;
  graphApiVersion: string;
  content: string;
  /** Provider time of the customer's last message; null means no customer message is known. */
  lastIncomingAt: Date | null;
  now: Date;
};
export type InstagramSendRequest = {
  method: 'POST';
  url: string;
  headers: { authorization: string; 'content-type': 'application/json' };
  body: string;
};
export type InstagramSendTransport = (
  request: InstagramSendRequest
) => Promise<{ status: number; body: unknown }>;
/** `not_accepted` is definitive and may be retried; `unknown` must never be retried automatically. */
export type InstagramSendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; code: SendFailureCode; outcome: 'not_accepted' | 'unknown' };

export type InstagramCapabilityState = 'synthetic_verified' | 'disabled' | 'not_implemented';
export type InstagramApprovalGateId =
  'SP-03' | 'PP-3' | 'Q-META-1' | 'Q-META-3' | 'LIVE_INTAKE_REVIEW';
export type InstagramApprovals = Record<InstagramApprovalGateId, 'not_approved' | 'approved'>;
export type InstagramStagedIntegration =
  | 'webhook_route_and_verifier_instagram_not_wired'
  | 'drain_receives_whatsapp_receipts_only'
  | 'outbox_sender_whatsapp_only'
  | 'graph_client_targets_facebook_host'
  | 'diagnostics_and_readiness_owned_by_p0_25';
export type InstagramCapability = keyof typeof INSTAGRAM_CAPABILITIES;
