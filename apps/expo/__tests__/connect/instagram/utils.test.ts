import { ApiError } from '@repo/api-client';

import {
  InstagramResponseMismatchError,
  canManageInstagram,
  classifyFailure,
  describeAttempt,
  describeChannel,
  isReconnectable,
  isRestartable,
  parseAttemptStatus,
  parseStartResult,
  parseTrustedSetupOrigin,
} from '@/connect/instagram/utils';

const WORKSPACE = '264442ff-4708-4ce5-84f6-999c19cc06d8';
const ATTEMPT = '27c192dc-2546-4504-a680-8773a763bfd4';
const CHANNEL = '81366ccb-dd14-4ad3-8312-de576969d5a2';
const ORIGIN = 'https://app.example.test';
const TICKET = 'T'.repeat(43);
/** Builds a setup link, overriding any one part to make it wrong. */
const setupUrl = (
  overrides: { origin?: string; path?: string; ticket?: string; ws?: string } = {}
) =>
  `${overrides.origin ?? ORIGIN}${overrides.path ?? '/connect/instagram'}#workspaceId=${overrides.ws ?? WORKSPACE}&ticket=${overrides.ticket ?? TICKET}`;
/** A start response carrying the given setup link. */
const started = (url = setupUrl()) => ({
  attemptId: ATTEMPT,
  setupUrl: url,
  expiresAt: '2027-01-02T00:00:00Z',
});
/** A status response for the attempt, with any field overridden. */
const status = (overrides: Record<string, unknown> = {}) => ({
  attemptId: ATTEMPT,
  channelType: 'instagram',
  status: 'open',
  failureReason: null,
  resultChannelId: null,
  expiresAt: '2027-01-02T00:00:00Z',
  ...overrides,
});

describe('Instagram connect utilities', () => {
  it('requires channels.manage', () => {
    expect(canManageInstagram(['channels.manage'])).toBe(true);
    expect(canManageInstagram(['orders.read', 'inbox.reply'])).toBe(false);
    expect(canManageInstagram([])).toBe(false);
  });

  it('accepts only a bare HTTPS or loopback HTTP origin', () => {
    expect(parseTrustedSetupOrigin(ORIGIN)).toBe(ORIGIN);
    expect(parseTrustedSetupOrigin('http://localhost:8081')).toBe('http://localhost:8081');
    expect(parseTrustedSetupOrigin('http://app.example.test')).toBeNull();
    expect(parseTrustedSetupOrigin(`${ORIGIN}/path`)).toBeNull();
    expect(parseTrustedSetupOrigin(`${ORIGIN}/`)).toBeNull();
    expect(parseTrustedSetupOrigin('https://user@app.example.test')).toBeNull();
    expect(parseTrustedSetupOrigin('not a url')).toBeNull();
    expect(parseTrustedSetupOrigin('javascript:alert(1)')).toBeNull();
  });

  it('binds a start result to the Instagram setup page, the trusted origin and the workspace', () => {
    expect(parseStartResult(started(), WORKSPACE, ORIGIN)).toEqual({
      attemptId: ATTEMPT,
      setupUrl: setupUrl(),
    });
    expect(
      parseStartResult(started(setupUrl({ ws: WORKSPACE.toUpperCase() })), WORKSPACE, ORIGIN)
    ).toBeTruthy();
    const refused = [
      setupUrl({ path: '/connect/whatsapp' }),
      setupUrl({ origin: 'https://evil.example.test' }),
      setupUrl({ ws: '9af8e62b-e870-4e53-94eb-babb7d8b31bf' }),
      setupUrl({ ticket: 'short' }),
      `${setupUrl()}&extra=1`.replace('#', '?x=1#'),
      `https://user:pw@app.example.test/connect/instagram#workspaceId=${WORKSPACE}&ticket=${TICKET}`,
      'not a url',
    ];
    for (const url of refused) {
      expect(() => parseStartResult(started(url), WORKSPACE, ORIGIN)).toThrow(
        InstagramResponseMismatchError
      );
    }
  });

  it('refuses every malformed spelling of the setup link', () => {
    const base = `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}&ticket=${TICKET}`;
    const malformed = [
      `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}&ti\tcket=${TICKET}`,
      `${base}\n`,
      `${base}\r`,
      `${base}\u0000`,
      `${base}\u007f`,
      `${base}\u00a0`,
      `${base}\u200b`,
      `${base}\u2028`,
      ` ${base}`,
      `${base} `,
      base.replace('/connect', '\\connect'),
      `${base}&ticket=${TICKET}`,
      `${base}&workspaceId=${WORKSPACE}`,
      `${base}&state=abc`,
      `${base}&`,
      `${base}&ticket`,
      `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}`,
      `${ORIGIN}/connect/instagram#ticket=${TICKET}`,
      `${ORIGIN}/connect/instagram#workspaceId=&ticket=${TICKET}`,
      `${ORIGIN}/connect/instagram#workspaceId=${WORKSPACE}&ticket=`,
      `${ORIGIN}/connect/instagram#`,
      `${ORIGIN}/connect/instagram`,
      base.replace('workspaceId=', 'workspaceId=%32'),
      base.replace(`ticket=${'T'.repeat(43)}`, `ticket=${'T'.repeat(42)}%54`),
      base.replace('#', '?x=1#'),
      base.replace('.test/', '.test:443/'),
      base.replace('app.example', 'APP.example'),
      base.replace('https://', 'HTTPS://'),
      base.replace('/connect/instagram', '/connect/instagram/'),
      base.replace('/connect/instagram', '/connect/Instagram'),
      base.replace('/connect/instagram', '/connect%2Finstagram'),
      base.replace('https://', 'https://user:pw@'),
      base.replace('/connect/instagram#', '/connect/instagram;x#'),
    ];
    for (const url of malformed) {
      expect(() => parseStartResult(started(url), WORKSPACE, ORIGIN)).toThrow(
        InstagramResponseMismatchError
      );
    }
  });

  it('returns a canonical link rebuilt from the validated workspace and ticket', () => {
    const reordered = `${ORIGIN}/connect/instagram#ticket=${TICKET}&workspaceId=${WORKSPACE.toUpperCase()}`;
    expect(parseStartResult(started(reordered), WORKSPACE, ORIGIN).setupUrl).toBe(setupUrl());
  });

  it('binds a reconnect result to exactly the requested channel', () => {
    const other = '91366ccb-dd14-4ad3-8312-de576969d5a2';
    const read = (overrides: Record<string, unknown>, requested?: string) =>
      parseAttemptStatus(status(overrides), ATTEMPT, requested);
    expect(
      read({ status: 'completed', resultChannelId: CHANNEL.toUpperCase() }, CHANNEL).status
    ).toBe('completed');
    expect(() => read({ status: 'completed', resultChannelId: other }, CHANNEL)).toThrow(
      InstagramResponseMismatchError
    );
    expect(() => read({ status: 'completed', resultChannelId: null }, CHANNEL)).toThrow(
      InstagramResponseMismatchError
    );
    expect(() => read({ status: 'failed', resultChannelId: other }, CHANNEL)).toThrow(
      InstagramResponseMismatchError
    );
    expect(read({ status: 'failed', failureReason: 'wrong_account' }, CHANNEL).status).toBe(
      'failed'
    );
    expect(read({ status: 'open' }, CHANNEL).status).toBe('open');
    expect(read({ status: 'completed', resultChannelId: other }).status).toBe('completed');
  });

  it('refuses a start result that breaks the contract', () => {
    expect(() => parseStartResult({ attemptId: 'x' }, WORKSPACE, ORIGIN)).toThrow();
    expect(() => parseStartResult({ ...started(), code: 'secret' }, WORKSPACE, ORIGIN)).toThrow();
  });

  it('accepts a status only for this Instagram attempt', () => {
    expect(parseAttemptStatus(status(), ATTEMPT.toUpperCase()).status).toBe('open');
    expect(() => parseAttemptStatus(status({ channelType: 'whatsapp' }), ATTEMPT)).toThrow(
      InstagramResponseMismatchError
    );
    expect(() =>
      parseAttemptStatus(status({ attemptId: '9af8e62b-e870-4e53-94eb-babb7d8b31bf' }), ATTEMPT)
    ).toThrow(InstagramResponseMismatchError);
    expect(() => parseAttemptStatus(status({ status: 'connected' }), ATTEMPT)).toThrow();
    expect(() => parseAttemptStatus(status({ token: 'secret' }), ATTEMPT)).toThrow();
  });

  it('sorts failures', () => {
    for (const code of [401, 403, 404]) {
      expect(classifyFailure(new ApiError(code, 'unknown_error', 'x'))).toBe('refused');
    }
    expect(classifyFailure(new ApiError(500, 'unknown_error', 'x'))).toBe('other');
    expect(classifyFailure(new TypeError('Network request failed'))).toBe('offline');
    expect(classifyFailure(new InstagramResponseMismatchError('attempt'))).toBe('invalid');
    expect(() => parseAttemptStatus({}, ATTEMPT)).toThrow();
    try {
      parseAttemptStatus({}, ATTEMPT);
    } catch (error) {
      expect(classifyFailure(error)).toBe('invalid');
    }
    expect(classifyFailure('boom')).toBe('other');
  });

  it('offers a reconnect only for a channel that needs one', () => {
    expect(isReconnectable(undefined)).toBe(false);
    for (const state of ['reauthorization_required', 'disconnected', 'error'] as const) {
      expect(isReconnectable({ channelId: CHANNEL, state })).toBe(true);
    }
    for (const state of ['connected', 'connecting'] as const) {
      expect(isReconnectable({ channelId: CHANNEL, state })).toBe(false);
    }
  });

  it('offers a new attempt only after a finished, retryable result', () => {
    const parsed = (overrides: Record<string, unknown>) =>
      parseAttemptStatus(status(overrides), ATTEMPT);
    expect(isRestartable(undefined)).toBe(false);
    for (const value of ['failed', 'cancelled', 'expired']) {
      expect(isRestartable(parsed({ status: value }))).toBe(true);
    }
    for (const value of ['open', 'calling_provider', 'unknown', 'completed']) {
      expect(isRestartable(parsed({ status: value }))).toBe(false);
    }
    expect(isRestartable(parsed({ status: 'failed', failureReason: 'forbidden' }))).toBe(false);
    expect(isRestartable(parsed({ status: 'failed', failureReason: 'wrong_account' }))).toBe(true);
  });

  it('describes each attempt result and channel state in plain words', () => {
    const parsed = (overrides: Record<string, unknown>) =>
      parseAttemptStatus(status(overrides), ATTEMPT);
    for (const value of [
      'open',
      'calling_provider',
      'unknown',
      'completed',
      'cancelled',
      'expired',
      'failed',
    ]) {
      expect(describeAttempt(parsed({ status: value }))).not.toBe('');
    }
    expect(describeAttempt(undefined)).toMatch(/Finish connecting/);
    expect(describeAttempt(parsed({ status: 'failed', failureReason: 'wrong_account' }))).toMatch(
      /different Instagram account/
    );
    expect(describeAttempt(parsed({ status: 'completed' }))).toMatch(
      /not the channel’s present health/
    );
    expect(describeChannel(undefined)).toBeNull();
    for (const state of [
      'connected',
      'connecting',
      'disconnected',
      'reauthorization_required',
      'error',
    ] as const) {
      expect(describeChannel({ channelId: CHANNEL, state })).not.toBeNull();
    }
  });
});
