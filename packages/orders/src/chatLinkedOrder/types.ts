import type { ApiClient } from '@repo/api-client';
import type { CreateManualOrderInput, InboxConversationDetail, Permission } from '@repo/contracts';

import type { CHAT_ORDER_REFUSALS } from './constants';

export type ChatOrderRefusal = (typeof CHAT_ORDER_REFUSALS)[keyof typeof CHAT_ORDER_REFUSALS];

// The authenticated actor the host already proved for this opening (session, member, workspace, readiness).
export type ChatOrderActor = Readonly<{
  userId: string;
  sessionId: string;
  openId: string;
  workspaceId: string;
  memberId: string;
  permissions: readonly Permission[];
  currency: string | null;
  canCreateOrder: boolean;
  client: ApiClient;
}>;

// A detail response stamped by its loader with the context it was fetched under.
// The detail DTO carries no workspace, so this stamp is the only tenant evidence.
export type ChatOrderDetailLoad = Readonly<{
  userId: string;
  sessionId: string;
  openId: string;
  workspaceId: string;
  client: ApiClient;
  signal: AbortSignal;
  requestedConversationId: string;
  detail: unknown;
}>;

declare const sellerReviewBrand: unique symbol;

// Opaque proof that the seller reviewed one exact payload for one launch and opening.
// It exposes no field; only `confirmSellerReview` mints it and only this module can read it.
export type SellerReview = Readonly<{ [sellerReviewBrand]: true }>;

// Detached, frozen snapshot of the linked customer taken from the authoritative detail.
export type ChatOrderLaunch = Readonly<{
  workspaceId: string;
  conversationId: string;
  contactId: string;
  channelType: InboxConversationDetail['channelType'];
  prefill: Readonly<{ customerId: string; customerDisplayName: string }>;
  requiresSellerReview: true;
  autoCreate: false;
  autoSend: false;
  // True only for the latest open launch, under the same actor, client and live signal.
  isCurrent(actor: ChatOrderActor | null): boolean;
}>;

export type ChatOrderAttachResult =
  { ok: true; input: CreateManualOrderInput } | { ok: false; reason: ChatOrderRefusal };

export type ChatOrderReviewResult =
  { ok: true; review: SellerReview } | { ok: false; reason: ChatOrderRefusal };

export type ChatOrderOpenResult =
  { ok: true; launch: ChatOrderLaunch } | { ok: false; reason: ChatOrderRefusal };
