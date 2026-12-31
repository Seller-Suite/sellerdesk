import { OVERVIEW_DESTINATIONS, OVERVIEW_STRINGS } from '@/overview/constants';
import {
  buildOverviewScopeKey,
  canReadReadiness,
  capabilityRows,
  describeReadinessVerdict,
  isPrivateOverviewAvailable,
  formatCheckedAt,
  overviewKey,
  overviewScopePrefix,
  permittedDestinations,
  samePermissions,
} from '@/overview/utils';

import {
  AGENT_PERMISSIONS,
  OVERVIEW_CHECKED_AT,
  OWNER_PERMISSIONS,
  buildCapabilities,
} from '../utils/overviewFixtures';

describe('query keys', () => {
  it('puts the scope, the mounted view and the read into the key, and the prefix selects both reads', () => {
    expect(overviewKey('scope', 'mount', 'capabilities')).toEqual([
      'workspace-overview',
      'scope',
      'mount',
      'capabilities',
    ]);
    expect(overviewKey('scope', 'mount', 'readiness').slice(0, 3)).toEqual(
      overviewScopePrefix('scope', 'mount')
    );
  });

  it('builds a scope key that changes with user, session, client, workspace or permissions and ignores permission order', () => {
    const base = {
      userId: 'u1',
      sessionId: 's1',
      sessionUserId: 'u1',
      clientRevision: 0,
      workspaceId: 'w1',
      permissions: ['b', 'a'],
    };
    const key = buildOverviewScopeKey(base);
    expect(buildOverviewScopeKey({ ...base, permissions: ['a', 'b'] })).toBe(key);
    for (const change of [
      { userId: 'u2' },
      { sessionId: 's2' },
      { sessionUserId: 'u2' },
      { clientRevision: 1 },
      { workspaceId: 'w2' },
      { permissions: ['a'] },
    ]) {
      expect(buildOverviewScopeKey({ ...base, ...change })).not.toBe(key);
    }
  });
});

describe('permissions', () => {
  it('asks for readiness only with the channel management permission', () => {
    expect(canReadReadiness(OWNER_PERMISSIONS)).toBe(true);
    expect(canReadReadiness(AGENT_PERMISSIONS)).toBe(false);
  });

  it('keeps only the destinations the permissions grant, in their fixed order', () => {
    const keys = permittedDestinations(AGENT_PERMISSIONS).map(({ key }) => key);
    expect(keys).toEqual(['inbox', 'orders', 'products', 'inventory', 'customers', 'members']);
    expect(permittedDestinations([])).toEqual([]);
    expect(permittedDestinations(OWNER_PERMISSIONS)).toHaveLength(OVERVIEW_DESTINATIONS.length);
  });

  it('compares permission sets regardless of order and duplicates', () => {
    expect(samePermissions(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(samePermissions(['a', 'a'], ['a'])).toBe(true);
    expect(samePermissions(['a'], ['a', 'b'])).toBe(false);
    expect(samePermissions(['a', 'c'], ['a', 'b'])).toBe(false);
  });
});

describe('capabilityRows', () => {
  it('reports each capability exactly as the server answered', () => {
    expect(
      capabilityRows(buildCapabilities({ canCreateOrder: true, canCreateProduct: false }))
    ).toEqual([
      { key: 'createOrder', label: 'Create orders', available: true },
      { key: 'createProduct', label: 'Add products', available: false },
      { key: 'adjustStock', label: 'Adjust stock', available: false },
    ]);
  });
});

describe('formatCheckedAt', () => {
  it('shows the time in the business timezone', () => {
    expect(formatCheckedAt(OVERVIEW_CHECKED_AT, 'Asia/Kolkata')).toContain('3:30');
    expect(formatCheckedAt(OVERVIEW_CHECKED_AT, 'UTC')).toContain('10:00');
  });

  it('falls back to UTC for an unknown timezone and to a notice for a bad timestamp', () => {
    expect(formatCheckedAt(OVERVIEW_CHECKED_AT, 'Not/AZone')).toContain('10:00');
    expect(formatCheckedAt('not a date', 'UTC')).toBe(OVERVIEW_STRINGS.timeUnknown);
  });
});

describe('describeReadinessVerdict', () => {
  it('never says Meta is verified unless the verdict is ready', () => {
    expect(describeReadinessVerdict('local_checks_passed')).toMatch(/not verified/);
    expect(describeReadinessVerdict('attention')).toMatch(/needs attention/);
    expect(describeReadinessVerdict('ready')).toMatch(/including Meta/);
  });
});

describe('isPrivateOverviewAvailable', () => {
  it('is available on web, and on a device only with recorded connectivity proof', () => {
    expect(isPrivateOverviewAvailable('web')).toBe(true);
    expect(isPrivateOverviewAvailable('ios')).toBe(false);
    expect(isPrivateOverviewAvailable('android')).toBe(false);
    expect(isPrivateOverviewAvailable('ios', true)).toBe(true);
  });
});
