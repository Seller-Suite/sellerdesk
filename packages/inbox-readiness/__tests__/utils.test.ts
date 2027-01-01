import { ApiError } from '@repo/api-client';

import { READINESS_STRINGS } from '../src/constants';
import {
  buildReadinessScopeKey,
  isReadinessRefusal,
  ReadinessBindingError,
  canReadReadiness,
  formatAge,
  formatTimestamp,
  isReadinessScopeComplete,
  toReadinessErrorView,
} from '../src/utils';
import { ADMIN_SCOPE, NOW } from './utils/healthFixtures';

describe('access helpers', () => {
  it('reads only with the channels permission and a complete scope', () => {
    expect(canReadReadiness(['channels.manage'])).toBe(true);
    expect(canReadReadiness(['inbox.read', 'orders.read'])).toBe(false);
    expect(isReadinessScopeComplete(ADMIN_SCOPE)).toBe(true);
    expect(isReadinessScopeComplete({ ...ADMIN_SCOPE, userId: '' })).toBe(false);
    expect(isReadinessScopeComplete({ ...ADMIN_SCOPE, workspaceId: '' })).toBe(false);
    expect(isReadinessScopeComplete({ ...ADMIN_SCOPE, memberId: '' })).toBe(false);
    expect(isReadinessScopeComplete({ ...ADMIN_SCOPE, sessionId: '' })).toBe(false);
  });

  it('keys a visit by user, session, client, workspace, role and the sorted permission set', () => {
    const key = buildReadinessScopeKey(ADMIN_SCOPE);
    for (const patch of [
      { userId: 'user-2' },
      { sessionId: 'session-2' },
      { clientRevision: 1 },
      { workspaceId: 'other' },
      { role: 'owner' },
      { permissions: ['channels.manage'] as const },
    ]) {
      expect(buildReadinessScopeKey({ ...ADMIN_SCOPE, ...patch })).not.toBe(key);
    }
    expect(
      buildReadinessScopeKey({ ...ADMIN_SCOPE, permissions: ['inbox.read', 'channels.manage'] })
    ).toBe(
      buildReadinessScopeKey({ ...ADMIN_SCOPE, permissions: ['channels.manage', 'inbox.read'] })
    );
  });

  it('treats only 401, 403 and 404 API errors as refusals', () => {
    expect(isReadinessRefusal(new ApiError(403, 'forbidden', 'x'))).toBe(true);
    expect(isReadinessRefusal(new ApiError(404, 'not_found', 'x'))).toBe(true);
    expect(isReadinessRefusal(new ApiError(401, 'unauthorized', 'x'))).toBe(true);
    expect(isReadinessRefusal(new ApiError(500, 'internal_error', 'x'))).toBe(false);
    expect(isReadinessRefusal(new Error('x'))).toBe(false);
  });
});

describe('toReadinessErrorView', () => {
  it('reports a workspace mismatch, local or from the client, as not shown and not a lost access', () => {
    for (const error of [
      new ReadinessBindingError(),
      new ApiError(502, 'response_workspace_mismatch', 'server words canary'),
    ]) {
      const view = toReadinessErrorView(error);
      expect(view).toMatchObject({ kind: 'mismatch', isAccessLost: false });
      expect(view.message).not.toContain('canary');
    }
  });

  it.each([
    [401, 'unauthorized', true],
    [403, 'forbidden', true],
    [404, 'notFound', true],
    [500, 'unknown', false],
  ])('maps an API %i to %s', (status, kind, isAccessLost) => {
    const view = toReadinessErrorView(new ApiError(status, 'code', 'server words canary'));
    expect(view).toMatchObject({ kind, isAccessLost });
    expect(view.message).not.toContain('canary');
  });

  it('treats a TypeError as a network failure and anything else as unknown', () => {
    expect(toReadinessErrorView(new TypeError('Network request failed'))).toEqual({
      kind: 'network',
      message: READINESS_STRINGS.networkBody,
      isAccessLost: false,
    });
    expect(toReadinessErrorView('boom').kind).toBe('unknown');
  });
});

describe('formatting', () => {
  it.each([
    [0, '0 s'],
    [59, '59 s'],
    [60, '1 min'],
    [3599, '59 min'],
    [3600, '1 h'],
    [86399, '23 h'],
    [172800, '2 d'],
  ])('formats %i seconds as %s', (seconds, text) => {
    expect(formatAge(seconds)).toBe(text);
  });

  it('writes timestamps in a fixed zone, so devices agree', () => {
    expect(formatTimestamp(NOW)).toContain('30 Dec 2026');
    expect(formatTimestamp(NOW)).toMatch(/3:30/);
  });
});
