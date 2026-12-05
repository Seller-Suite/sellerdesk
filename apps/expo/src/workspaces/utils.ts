import { ApiError } from '@repo/api-client';

import { CREATE_WORKSPACE_MAX_RETRIES } from './constants';

/**
 * Decides whether a failed create is tried again: only network failures (fetch rejects with a TypeError)
 * and 5xx responses, a bounded number of times. Invalid response bodies and other errors are not retried.
 * It is safe because every attempt carries the same idempotency key.
 */
export function shouldRetryCreateWorkspace(failureCount: number, error: unknown) {
  if (failureCount >= CREATE_WORKSPACE_MAX_RETRIES) {
    return false;
  }
  if (error instanceof ApiError) {
    return error.status >= 500;
  }
  return error instanceof TypeError;
}
