import { ApiError } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { QueryClient } from '@tanstack/react-query';

import { ERASURE_IMPACT_STRINGS } from '../../src/customerPrivacy/constants';
import {
  erasureImpactQueryKey,
  removeErasureImpactAfterRefusal,
  removeErasureImpactOutsideVisit,
  removeErasureImpactVisit,
} from '../../src/customerPrivacy/queryKeys';
import {
  buildErasureScopeKey,
  canReviewErasureImpact,
  isPrivacyTargetComplete,
  toErasureImpactErrorView,
} from '../../src/customerPrivacy/utils';
import { SECOND_USER_ID, SECOND_WORKSPACE_ID, USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

const TARGET = {
  userId: USER_ID,
  sessionId: 'session-a',
  sessionUserId: USER_ID,
  workspaceId: WORKSPACE_ID,
  permissions: permissionsForRole(WorkspaceRole.ADMIN),
  customerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  ready: true,
};

describe('customer privacy utils', () => {
  it('allows review only with the privacy permission, per the role matrix', () => {
    expect(canReviewErasureImpact(permissionsForRole(WorkspaceRole.OWNER))).toBe(true);
    expect(canReviewErasureImpact(permissionsForRole(WorkspaceRole.ADMIN))).toBe(true);
    expect(canReviewErasureImpact(permissionsForRole(WorkspaceRole.MODERATOR))).toBe(false);
    expect(canReviewErasureImpact(permissionsForRole(WorkspaceRole.AGENT))).toBe(false);
    expect(canReviewErasureImpact([])).toBe(false);
  });

  it('requires a user, a session, its user, a workspace and a customer, none blank', () => {
    expect(isPrivacyTargetComplete(TARGET)).toBe(true);
    for (const field of [
      'userId',
      'sessionId',
      'sessionUserId',
      'workspaceId',
      'customerId',
    ] as const) {
      expect(isPrivacyTargetComplete({ ...TARGET, [field]: '' })).toBe(false);
      expect(isPrivacyTargetComplete({ ...TARGET, [field]: '   ' })).toBe(false);
    }
  });

  it('treats a session that belongs to another user as incoherent, never complete', () => {
    expect(isPrivacyTargetComplete({ ...TARGET, sessionUserId: SECOND_USER_ID })).toBe(false);
    expect(
      isPrivacyTargetComplete({ ...TARGET, userId: SECOND_USER_ID, sessionUserId: SECOND_USER_ID })
    ).toBe(true);
  });

  it('names the whole visit in the scope key: each part changes it, readiness does not', () => {
    const key = buildErasureScopeKey(TARGET, 0);
    expect(buildErasureScopeKey({ ...TARGET }, 0)).toBe(key);
    expect(buildErasureScopeKey({ ...TARGET, ready: false }, 0)).toBe(key);
    const changed = [
      buildErasureScopeKey({ ...TARGET, userId: SECOND_USER_ID, sessionUserId: SECOND_USER_ID }, 0),
      buildErasureScopeKey({ ...TARGET, sessionId: 'session-b' }, 0),
      buildErasureScopeKey(TARGET, 1),
      buildErasureScopeKey({ ...TARGET, workspaceId: SECOND_WORKSPACE_ID }, 0),
      buildErasureScopeKey({ ...TARGET, permissions: ['customers.erase'] }, 0),
      buildErasureScopeKey({ ...TARGET, customerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }, 0),
    ];
    expect(new Set([key, ...changed]).size).toBe(changed.length + 1);
  });

  it('does not let permission order change the visit', () => {
    const reversed = [...TARGET.permissions].reverse();
    expect(buildErasureScopeKey({ ...TARGET, permissions: reversed }, 0)).toBe(
      buildErasureScopeKey(TARGET, 0)
    );
  });

  it('maps failures to fixed copy and never echoes server text', () => {
    expect(toErasureImpactErrorView(new ApiError(403, 'forbidden', 'SERVER')).message).toBe(
      ERASURE_IMPACT_STRINGS.forbidden
    );
    expect(toErasureImpactErrorView(new ApiError(404, 'not_found', 'SERVER')).kind).toBe(
      'notFound'
    );
    expect(toErasureImpactErrorView(new ApiError(401, 'x', 'SERVER')).kind).toBe('unauthorized');
    expect(toErasureImpactErrorView(new ApiError(500, 'x', 'SERVER')).message).toBe(
      ERASURE_IMPACT_STRINGS.unknown
    );
    expect(toErasureImpactErrorView(new TypeError('offline')).kind).toBe('network');
    expect(toErasureImpactErrorView(new Error('boom')).kind).toBe('unknown');
    expect(toErasureImpactErrorView(null).kind).toBe('unknown');
  });

  describe('cache wipes', () => {
    const scopeA = buildErasureScopeKey(TARGET, 0);
    const scopeB = buildErasureScopeKey({ ...TARGET, sessionId: 'session-b' }, 0);
    const scopeOtherWorkspace = buildErasureScopeKey(
      { ...TARGET, workspaceId: SECOND_WORKSPACE_ID },
      0
    );

    /** Seeds one review per visit in two workspaces and an unrelated key. */
    function seed() {
      const client = new QueryClient();
      const keys = {
        own: erasureImpactQueryKey(WORKSPACE_ID, scopeA),
        sameWorkspace: erasureImpactQueryKey(WORKSPACE_ID, scopeB),
        otherWorkspace: erasureImpactQueryKey(SECOND_WORKSPACE_ID, scopeOtherWorkspace),
      };
      for (const key of Object.values(keys)) client.setQueryData(key, { counts: 1 });
      client.setQueryData(['orders', 'detail', WORKSPACE_ID], { keep: true });
      const present = () =>
        Object.fromEntries(
          Object.entries(keys).map(([name, key]) => [name, client.getQueryData(key) !== undefined])
        );
      return { client, keys, present };
    }

    it('keys by workspace at index 2, then the visit scope', () => {
      const key = erasureImpactQueryKey(WORKSPACE_ID, scopeA);
      expect(key.slice(0, 3)).toEqual(['customer-privacy', 'erasure-impact', WORKSPACE_ID]);
      expect(key[3]).toBe(scopeA);
    });

    it('removes exactly one visit’s answer, synchronously', async () => {
      const { client, keys, present } = seed();
      const done = removeErasureImpactVisit(client, keys.own);
      expect(present()).toEqual({ own: false, sameWorkspace: true, otherWorkspace: true });
      await done;
    });

    it('drops every other visit and keeps the current one', async () => {
      const { client, keys, present } = seed();
      await removeErasureImpactOutsideVisit(client, keys.own);
      expect(present()).toEqual({ own: true, sameWorkspace: false, otherWorkspace: false });
      expect(client.getQueryData(['orders', 'detail', WORKSPACE_ID])).toEqual({ keep: true });
    });

    it('wipes by how much access was lost', async () => {
      const lost401 = seed();
      await removeErasureImpactAfterRefusal(lost401.client, lost401.keys.own, 401);
      expect(Object.values(lost401.present())).toEqual([false, false, false]);
      const lost403 = seed();
      await removeErasureImpactAfterRefusal(lost403.client, lost403.keys.own, 403);
      expect(lost403.present()).toEqual({ own: false, sameWorkspace: false, otherWorkspace: true });
      const lost404 = seed();
      await removeErasureImpactAfterRefusal(lost404.client, lost404.keys.own, 404);
      expect(lost404.present()).toEqual({ own: false, sameWorkspace: true, otherWorkspace: true });
      expect(lost404.client.getQueryData(['orders', 'detail', WORKSPACE_ID])).toEqual({
        keep: true,
      });
    });
  });
});
