import {
  inboxLinkedCustomerRequestSchema,
  inboxLinkedCustomerResponseSchema,
  type InboxLinkedCustomerResponse,
} from '@repo/contracts';

import { registerRequestDispatchGuard } from './authenticatedFetch';
import type { ApiClient } from './client';
import { ApiError, toApiError } from './errors';

export type LinkedCustomerAttempt = Readonly<{
  client: ApiClient;
  workspaceId: string;
  userId: string;
  sessionId: string;
  memberId: string;
  conversationId: string;
  customerId: string;
  canReadOrders: boolean;
  isCurrent: () => boolean;
}>;

export class LinkedCustomerRetired extends Error {
  constructor() {
    super('Linked customer opening retired.');
    this.name = 'LinkedCustomerRetired';
  }
}

/** Strict body-only linked read; never call an unlinked directory endpoint as fallback. */
export async function readInboxLinkedCustomer(
  attempt: LinkedCustomerAttempt,
  signal?: AbortSignal
): Promise<InboxLinkedCustomerResponse> {
  const {
    client,
    workspaceId,
    userId,
    sessionId,
    memberId,
    conversationId,
    customerId,
    canReadOrders,
    isCurrent,
  } = attempt;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const live = () =>
    !controller.signal.aborted &&
    attempt.client === client &&
    attempt.workspaceId === workspaceId &&
    attempt.userId === userId &&
    attempt.sessionId === sessionId &&
    attempt.memberId === memberId &&
    attempt.conversationId === conversationId &&
    attempt.customerId === customerId &&
    attempt.canReadOrders === canReadOrders &&
    attempt.isCurrent === isCurrent &&
    isCurrent();
  const assertCurrent = () => {
    if (!live()) throw new LinkedCustomerRetired();
  };
  const release = registerRequestDispatchGuard(controller.signal, live);
  try {
    assertCurrent();
    const json = inboxLinkedCustomerRequestSchema.parse({
      expectedUserId: userId,
      expectedMemberId: memberId,
      expectedSessionId: sessionId,
      expectedCustomerId: customerId,
    });
    const response = await client.api.workspaces[':workspaceId'].inbox.conversations[
      ':conversationId'
    ]['linked-customer'].$post(
      { param: { workspaceId, conversationId }, json },
      { init: { signal: controller.signal, cache: 'no-store' } }
    );
    const retired = (): never => {
      if ([401, 403, 404].includes(response.status))
        throw new ApiError(response.status, 'unknown_error', 'Request failed');
      throw new LinkedCustomerRetired();
    };
    if (!live()) retired();
    if (!response.ok) {
      const error = await toApiError(response);
      if (!live()) retired();
      throw error;
    }
    if (response.status !== 200) throw new Error('Linked customer response mismatch.');
    let raw: unknown;
    try {
      raw = await response.json();
    } catch (error) {
      if (!live()) retired();
      throw error;
    }
    assertCurrent();
    const result = inboxLinkedCustomerResponseSchema.parse(raw);
    assertCurrent();
    if (
      result.workspaceId !== workspaceId ||
      result.userId !== userId ||
      result.sessionId !== sessionId ||
      result.memberId !== memberId ||
      result.conversationId !== conversationId ||
      result.customer.customerId !== customerId ||
      (!canReadOrders && result.customer.orders !== null) ||
      new Set(result.customer.orders?.recent.map((order) => order.orderId)).size !==
        (result.customer.orders?.recent.length ?? 0)
    )
      throw new Error('Linked customer response mismatch.');
    return result;
  } finally {
    release();
    signal?.removeEventListener('abort', abort);
  }
}
