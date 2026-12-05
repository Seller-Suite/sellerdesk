import { ApiError } from '@repo/api-client';

import { shouldRetryCreateWorkspace } from '@/workspaces/utils';

describe('shouldRetryCreateWorkspace', () => {
  it('retries a network failure', () => {
    expect(shouldRetryCreateWorkspace(0, new TypeError('Network request failed'))).toBe(true);
  });

  it('retries a server error', () => {
    expect(shouldRetryCreateWorkspace(0, new ApiError(503, 'internal_error', 'Down'))).toBe(true);
  });

  it.each([400, 403, 409, 422, 429])('does not retry a %s response', (status) => {
    expect(shouldRetryCreateWorkspace(0, new ApiError(status, 'x', 'No'))).toBe(false);
  });

  it('does not retry an invalid response body or an unknown error', () => {
    expect(shouldRetryCreateWorkspace(0, new SyntaxError('Unexpected token'))).toBe(false);
    expect(shouldRetryCreateWorkspace(0, new Error('boom'))).toBe(false);
  });

  it('stops after the bounded number of retries', () => {
    expect(shouldRetryCreateWorkspace(1, new TypeError('x'))).toBe(true);
    expect(shouldRetryCreateWorkspace(2, new TypeError('x'))).toBe(false);
  });
});
