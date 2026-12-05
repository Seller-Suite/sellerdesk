import { ApiError } from '@repo/api-client';

import { CREATE_WORKSPACE_MAX_RETRIES } from './constants';

/**
 * Decides whether a failed create is tried again: only network failures and 5xx responses, a bounded
 * number of times. It is safe because every attempt carries the same idempotency key.
 */
export function shouldRetryCreateWorkspace(failureCount: number, error: unknown) {
  if (failureCount >= CREATE_WORKSPACE_MAX_RETRIES) {
    return false;
  }
  return !(error instanceof ApiError) || error.status >= 500;
}
