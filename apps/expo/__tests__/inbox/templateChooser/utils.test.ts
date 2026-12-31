import { ApiError } from '@repo/api-client';

import {
  RetiredVisitError,
  buildScopeKey,
  describeLoadError,
  formatSyncedAt,
  isCompleteTarget,
  isTemplateReadRefusal,
  shouldRetryLoad,
  unsupportedMessage,
} from '@/inbox/templateChooser/utils';

describe('describeLoadError', () => {
  it.each([
    [401, 'Sign in again to view templates.', false],
    [403, 'You do not have permission to view templates.', false],
    [404, 'This channel is no longer available.', false],
    [500, 'Could not load approved templates.', true],
  ])('maps a %s response', (status, message, retryable) => {
    expect(describeLoadError(new ApiError(status, 'test_code', 'Test'))).toEqual({
      message,
      retryable,
    });
  });

  it('tells a lost workspace apart from a lost channel', () => {
    expect(describeLoadError(new ApiError(404, 'workspace_not_found', 'Test'))).toEqual({
      message: 'You do not have access to templates in this workspace.',
      retryable: false,
    });
  });

  it('treats an unknown failure as retryable', () => {
    expect(describeLoadError(new Error('offline'))).toEqual({
      message: 'Could not load approved templates.',
      retryable: true,
    });
  });
});

describe('shouldRetryLoad', () => {
  it('retries server and network failures a bounded number of times', () => {
    expect(shouldRetryLoad(0, new ApiError(503, 'service_unavailable', 'Down'))).toBe(true);
    expect(shouldRetryLoad(1, new Error('offline'))).toBe(true);
    expect(shouldRetryLoad(2, new Error('offline'))).toBe(false);
  });

  it('never retries a client error', () => {
    for (const status of [400, 401, 403, 404, 422])
      expect(shouldRetryLoad(0, new ApiError(status, 'test_code', 'No'))).toBe(false);
  });
});

describe('unsupportedMessage', () => {
  it('names the reason and stays silent for a usable template', () => {
    expect(unsupportedMessage({ unsupportedReason: null })).toBeUndefined();
    expect(unsupportedMessage({ unsupportedReason: 'unsupported_header' })).toMatch(/media header/);
    expect(unsupportedMessage({ unsupportedReason: 'unsupported_content' })).toMatch(/content/);
  });
});

describe('formatSyncedAt', () => {
  it('formats an instant for display without throwing', () => {
    expect(formatSyncedAt('2026-05-01T10:00:00.000Z')).toMatch(/2026/);
  });
});

describe('isTemplateReadRefusal', () => {
  it('is true only for a real 401, 403 or 404 from the server', () => {
    for (const status of [401, 403, 404])
      expect(isTemplateReadRefusal(new ApiError(status, 'test_code', 'No'))).toBe(true);
    for (const status of [400, 409, 422, 429, 500, 503])
      expect(isTemplateReadRefusal(new ApiError(status, 'test_code', 'No'))).toBe(false);
    expect(isTemplateReadRefusal(new Error('offline'))).toBe(false);
    expect(isTemplateReadRefusal(new DOMException('aborted', 'AbortError'))).toBe(false);
  });
});

describe('buildScopeKey', () => {
  const base = {
    userId: 'u',
    sessionId: 's',
    revision: 0,
    workspaceId: 'w',
    permissions: ['b', 'a'],
    channelId: 'c',
    target: { consumerId: 'k', conversationId: 'v', openingId: 'o' },
  };

  it('ignores permission order and changes with every part of the identity', () => {
    expect(buildScopeKey({ ...base, permissions: ['a', 'b'] })).toBe(buildScopeKey(base));
    for (const change of [
      { userId: 'x' },
      { sessionId: 'x' },
      { revision: 1 },
      { workspaceId: 'x' },
      { permissions: ['a'] },
      { channelId: 'x' },
      { target: { ...base.target, consumerId: 'x' } },
      { target: { ...base.target, conversationId: 'x' } },
      { target: { ...base.target, openingId: 'x' } },
    ])
      expect(buildScopeKey({ ...base, ...change })).not.toBe(buildScopeKey(base));
  });
});

describe('isCompleteTarget', () => {
  it('needs a non-blank consumer, conversation and opening', () => {
    const full = { consumerId: 'k', conversationId: 'v', openingId: 'o' };
    expect(isCompleteTarget(full)).toBe(true);
    for (const part of ['consumerId', 'conversationId', 'openingId'] as const) {
      expect(isCompleteTarget({ ...full, [part]: '' })).toBe(false);
      expect(isCompleteTarget({ ...full, [part]: '  ' })).toBe(false);
    }
  });
});

describe('a retired visit', () => {
  it('is never retried', () => {
    expect(shouldRetryLoad(0, new RetiredVisitError())).toBe(false);
  });
});
