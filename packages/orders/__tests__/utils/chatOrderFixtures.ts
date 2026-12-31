import { createApiClient } from '@repo/api-client';
import type { CreateManualOrderInput } from '@repo/contracts';

import type { ChatOrderActor, ChatOrderDetailLoad } from '../../src/chatLinkedOrder';
import { buildPublicOrder, SECOND_WORKSPACE_ID, USER_ID, WORKSPACE_ID } from './orderFixtures';

/** Synthetic ids only; no provider, live data or real customer. */
export const MEMBER_ID = '8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e1f';
export const CONVERSATION_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
export const OTHER_CONVERSATION_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
export const CONTACT_ID = 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f';
export const CUSTOMER_ID = buildPublicOrder().customerId;
export const OTHER_CUSTOMER_ID = 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f70';
export const FULL_PERMISSIONS = [
  'orders.create',
  'orders.read',
  'inbox.read',
  'products.read',
] as const;

/** A transport that records calls so tests can prove nothing is ever sent. */
export function buildClient() {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
  return { fetchMock, client: createApiClient('http://api.test', { fetch: fetchMock }) };
}

/** A ready actor with any part replaced. */
export function buildActor(
  client: ChatOrderActor['client'],
  overrides: Partial<ChatOrderActor> = {}
): ChatOrderActor {
  return {
    userId: USER_ID,
    sessionId: 'session',
    openId: 'open',
    workspaceId: WORKSPACE_ID,
    memberId: MEMBER_ID,
    permissions: [...FULL_PERMISSIONS],
    currency: 'INR',
    canCreateOrder: true,
    client,
    ...overrides,
  };
}

/** A conversation detail as the typed Inbox contract returns it, with any part replaced. */
export function buildDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: CONVERSATION_ID,
    channelId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    channelType: 'whatsapp',
    contact: { id: CONTACT_ID, displayName: 'TEST-ONLY Contact', handle: null, phone: null },
    customer: { id: CUSTOMER_ID, displayName: 'TEST-ONLY Customer' },
    status: 'open',
    needsAction: true,
    needsActionReason: 'customer_waiting',
    unreadCount: 1,
    sortAt: '2026-12-30T10:00:00.000Z',
    lastMessagePreview: null,
    lastMessageKind: null,
    lastMessageDirection: null,
    version: 1,
    lastReadMessageId: null,
    forcedUnread: false,
    needsActionManual: false,
    window: { state: 'open', expiresAt: null },
    ...overrides,
  };
}

/** A detail load stamped with the actor's own context, with any part replaced. */
export function buildLoad(
  actor: ChatOrderActor,
  overrides: Partial<ChatOrderDetailLoad> = {}
): ChatOrderDetailLoad {
  return {
    userId: actor.userId,
    sessionId: actor.sessionId,
    openId: actor.openId,
    workspaceId: actor.workspaceId,
    client: actor.client,
    signal: new AbortController().signal,
    requestedConversationId: CONVERSATION_ID,
    detail: buildDetail(),
    ...overrides,
  };
}

/** A composed manual input for the linked customer, as the existing composer would return it. */
export function buildManualInput(
  overrides: Partial<CreateManualOrderInput> = {}
): CreateManualOrderInput {
  const order = buildPublicOrder();
  return {
    customerId: CUSTOMER_ID,
    shippingMinor: 6000,
    shippingAddress: { ...order.shippingAddress! },
    lines: [{ variantId: order.items[0]!.variantId, quantity: 2, discountMinor: 0 }],
    ...overrides,
  };
}

export { SECOND_WORKSPACE_ID };
