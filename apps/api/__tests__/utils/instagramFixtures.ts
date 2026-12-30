import { createHmac } from 'node:crypto';

import type {
  InstagramCapability,
  InstagramChannelRoute,
} from '../../src/modules/integrations/metaNative/instagram/types';

// Every value is synthetic: reserved-looking numeric ids and a throwaway signing secret.
export const IG_SECRET = 'synthetic-instagram-secret';
export const IG_ACCOUNT = '17841400000000001';
export const IG_OTHER_ACCOUNT = '17841400000000002';
export const IG_CUSTOMER = '123456789012345';
export const IG_TIMESTAMP = 1798423200000;
export const IG_WORKSPACE = '00000000-0000-4000-8000-000000000001';
export const IG_CHANNEL = '00000000-0000-4000-8000-0000000000c1';
export const IG_TOKEN = 'SYNTHETIC_instagram_token_canary';

// A connected Instagram channel row as the registry would return it.
export function channelRoute(over: Partial<InstagramChannelRoute> = {}): InstagramChannelRoute {
  return {
    id: IG_CHANNEL,
    workspaceId: IG_WORKSPACE,
    type: 'instagram',
    providerIdentityRef: IG_ACCOUNT,
    status: 'connected',
    ...over,
  };
}

// Build a customer-to-account messaging event around one message object.
export function incoming(message: Record<string, unknown>) {
  return {
    sender: { id: IG_CUSTOMER },
    recipient: { id: IG_ACCOUNT },
    timestamp: IG_TIMESTAMP,
    message,
  };
}

// Build an account-to-customer echo event with the given provider message id.
export function echo(mid: string, text: string) {
  return {
    sender: { id: IG_ACCOUNT },
    recipient: { id: IG_CUSTOMER },
    timestamp: IG_TIMESTAMP + 1000,
    message: { mid, text, is_echo: true },
  };
}

// Wrap messaging events for the chosen account.
export function envelope(messaging: unknown[], id = IG_ACCOUNT) {
  return { object: 'instagram', entry: [{ id, messaging }] };
}

// Sign exactly the given bytes, as the provider signs the raw request body.
export function signRaw(raw: Uint8Array, secret = IG_SECRET) {
  return {
    raw,
    signature: 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
  };
}

// Serialize and sign a JSON body.
export function signedBytes(body: unknown, secret = IG_SECRET) {
  return signRaw(new TextEncoder().encode(JSON.stringify(body)), secret);
}

/** Which named fixture exercises each synthetic-verified capability. */
export const FIXTURE_COVERAGE: Partial<Record<InstagramCapability, readonly string[]>> = {
  connect_plan: ['instagramConnect.test: create, reconnect, wrong account, expiry, replay'],
  receive_text: ['instagramReceiptMapper.test: inbound text'],
  receive_echo: ['instagramReceiptMapper.test: echo', 'instagramEndToEnd.test: reply echo'],
  receive_postback_title: ['instagramReceiptMapper.test: postback title'],
  receipt_routing: ['instagramReceiptMapper.test: unknown and disconnected accounts'],
  reply_text: ['instagramSendMessage.test: accepted text', 'instagramEndToEnd.test: reply'],
};
