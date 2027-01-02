import {
  customerErasureImpactResponseSchema,
  type CustomerErasureImpactResponse,
} from '@repo/contracts';

import type { ApiClient } from './client';
import { registerRequestDispatchGuard } from './authenticatedFetch';
import { ApiError, toApiError } from './errors';

/** The workspace and customer whose erasure impact is read; both come from the caller's verified screen scope. */
export type CustomerPrivacyScope = { workspaceId: string; customerId: string };
type ErasureReadOptions = { signal?: AbortSignal } & (
  | { expectedMemberId?: never; isCurrent?: never }
  | { expectedMemberId: string; isCurrent: () => boolean }
);

/** Reads the counts-only erasure impact preview of one customer, uncached, and validates the answer strictly. */
export async function getCustomerErasureImpact(
  client: ApiClient,
  { workspaceId, customerId }: CustomerPrivacyScope,
  options: ErasureReadOptions = {}
): Promise<CustomerErasureImpactResponse> {
  const { signal, expectedMemberId, isCurrent } = options;
  const controller = expectedMemberId === undefined ? undefined : new AbortController();
  const abort = () => controller?.abort();
  if (controller) {
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  }
  const requestSignal = controller?.signal ?? signal;
  const live = () =>
    !requestSignal?.aborted && (expectedMemberId === undefined || isCurrent?.() === true);
  const release = controller ? registerRequestDispatchGuard(controller.signal, live) : undefined;
  try {
    const retired = () => new Error('Customer erasure read retired.');
    if (!live()) throw retired();
    const endpoint =
      client.api.workspaces[':workspaceId']['customer-privacy'][':customerId']['erasure-impact'];
    const response =
      expectedMemberId === undefined
        ? await endpoint.$get(
            { param: { workspaceId, customerId } },
            { init: { signal: requestSignal, cache: 'no-store' } }
          )
        : await endpoint['actor-bound'].$post(
            { param: { workspaceId, customerId }, json: { expectedMemberId } },
            { init: { signal: requestSignal, cache: 'no-store' } }
          );
    const rejectRetired = (): never => {
      if ([401, 403, 404].includes(response.status))
        throw new ApiError(response.status, 'unknown_error', 'Request failed');
      throw retired();
    };
    if (!live()) rejectRetired();
    if (!response.ok) {
      try {
        const error = await toApiError(response);
        if (!live()) rejectRetired();
        throw error;
      } catch (error) {
        if (!live()) rejectRetired();
        throw error;
      }
    }
    if (response.status !== 200)
      throw new ApiError(502, 'response_status_mismatch', 'Request failed');
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      if (!live()) rejectRetired();
      throw error;
    }
    if (!live()) rejectRetired();
    const preview = customerErasureImpactResponseSchema.parse(body);
    if (!live()) rejectRetired();
    return preview;
  } finally {
    release?.();
    if (controller) signal?.removeEventListener('abort', abort);
  }
}
