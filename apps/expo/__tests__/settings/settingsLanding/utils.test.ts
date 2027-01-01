import {
  BILLING_CURRENCIES,
  ENFORCED_LIMIT_KEYS,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  WorkspaceRole,
  permissionsForRole,
} from '@repo/contracts';

import { CHANNEL_CONNECTION_PATH, CHANNELS_MANAGE_PERMISSION } from '@/channelConnection/constants';
import { BUSINESS_SETTINGS_PERMISSION } from '@/settings/constants';
import {
  PLAN_VIEW_PERMISSION,
  SETTINGS_LANDING_ENTRIES,
} from '@/settings/settingsLanding/constants';
import type { SettingsLandingStateInput } from '@/settings/settingsLanding/types';
import {
  buildPlanComparison,
  buildSettingsLandingScopeKey,
  canViewPlanComparison,
  isNonBlank,
  isSettingsOpenAllowed,
  listPersonalSettingsEntries,
  listVisibleSettingsEntries,
  resolveSettingsLandingState,
} from '@/settings/settingsLanding/utils';
import { MEMBERS_VIEW_PERMISSION } from '@/workspaceMembers/constants';

/** A settled, coherent session with a selected business; each case changes one fact. */
function stateInput(overrides: Partial<SettingsLandingStateInput> = {}): SettingsLandingStateInput {
  return {
    isPending: false,
    isRefetching: false,
    hasError: false,
    userId: 'user-1',
    sessionId: 'session-1',
    sessionUserId: 'user-1',
    isSelectionReady: true,
    hasWorkspace: true,
    ...overrides,
  };
}

describe('SETTINGS_LANDING_ENTRIES', () => {
  it('points at the existing routes and reuses the destinations’ own permissions', () => {
    expect(
      SETTINGS_LANDING_ENTRIES.map(({ key, href, permission }) => [key, href, permission])
    ).toEqual([
      ['business', '/business-settings', BUSINESS_SETTINGS_PERMISSION],
      ['team', '/members', MEMBERS_VIEW_PERMISSION],
      ['channels', CHANNEL_CONNECTION_PATH, CHANNELS_MANAGE_PERMISSION],
      ['account', '/account-settings', undefined],
    ]);
  });

  it('has unique keys and a visible title and description for each entry', () => {
    const keys = SETTINGS_LANDING_ENTRIES.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of SETTINGS_LANDING_ENTRIES) {
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
    }
  });
});

describe('resolveSettingsLandingState', () => {
  it('is ready for a settled, coherent session with a selected business', () => {
    expect(resolveSettingsLandingState(stateInput())).toBe('ready');
  });

  it.each([
    ['a pending session', { isPending: true }],
    ['a refetching session', { isRefetching: true }],
    ['an unsettled selection', { isSelectionReady: false }],
  ])('is loading for %s', (_name, change) => {
    expect(resolveSettingsLandingState(stateInput(change))).toBe('loading');
  });

  it('keeps loading ahead of a session problem so a transient error is not shown as a refusal', () => {
    expect(resolveSettingsLandingState(stateInput({ isRefetching: true, hasError: true }))).toBe(
      'loading'
    );
  });

  it.each([
    ['a session error', { hasError: true }],
    ['no user', { userId: undefined }],
    ['no session', { sessionId: undefined }],
    ['a blank user id', { userId: '  ', sessionUserId: '  ' }],
    ['an empty session id', { sessionId: '' }],
    ['a session of another user', { sessionUserId: 'user-2' }],
    ['a session with no user id at all', { sessionUserId: undefined, userId: undefined }],
  ])('fails closed for %s', (_name, change) => {
    expect(resolveSettingsLandingState(stateInput(change))).toBe('sessionProblem');
  });

  it('reports no business only after the session is coherent', () => {
    expect(resolveSettingsLandingState(stateInput({ hasWorkspace: false }))).toBe('noWorkspace');
    expect(
      resolveSettingsLandingState(stateInput({ hasWorkspace: false, sessionUserId: 'user-2' }))
    ).toBe('sessionProblem');
  });
});

describe('listVisibleSettingsEntries', () => {
  it.each([
    [WorkspaceRole.OWNER, ['business', 'team', 'channels', 'account'], 0],
    [WorkspaceRole.ADMIN, ['business', 'team', 'channels', 'account'], 0],
    [WorkspaceRole.MODERATOR, ['team', 'account'], 2],
    [WorkspaceRole.AGENT, ['team', 'account'], 2],
  ])('offers %s the entries its permissions allow', (role, keys, hiddenCount) => {
    const result = listVisibleSettingsEntries(permissionsForRole(role));
    expect(result.visible.map((entry) => entry.key)).toEqual(keys);
    expect(result.hiddenCount).toBe(hiddenCount);
  });

  it('offers only the personal account with no permissions at all', () => {
    const result = listVisibleSettingsEntries([]);
    expect(result.visible.map((entry) => entry.key)).toEqual(['account']);
    expect(result.hiddenCount).toBe(3);
  });

  it('does not treat the owner flag or a similar permission as settings access', () => {
    const result = listVisibleSettingsEntries(['workspace.owner', 'members.manage', 'plan.view']);
    expect(result.visible.map((entry) => entry.key)).toEqual(['account']);
  });
});

describe('listPersonalSettingsEntries', () => {
  it('lists only entries that need no permission', () => {
    expect(listPersonalSettingsEntries().map((entry) => entry.key)).toEqual(['account']);
  });
});

describe('canViewPlanComparison', () => {
  it.each(Object.values(WorkspaceRole))('follows plan.view for %s', (role) => {
    expect(canViewPlanComparison(permissionsForRole(role))).toBe(
      permissionsForRole(role).includes(PLAN_VIEW_PERMISSION)
    );
  });

  it('is off without plan.view, even with plan.purchase', () => {
    expect(canViewPlanComparison(['plan.purchase', 'workspace.settings'])).toBe(false);
    expect(canViewPlanComparison([PLAN_VIEW_PERMISSION])).toBe(true);
  });
});

describe('buildPlanComparison', () => {
  const plans = buildPlanComparison();

  it('lists every catalogue plan in display order', () => {
    expect(plans.map((plan) => plan.code)).toEqual([...PLAN_CODES_IN_ORDER]);
    expect(plans.map((plan) => plan.name)).toEqual(
      PLAN_CODES_IN_ORDER.map((code) => PLAN_CATALOGUE[code].name)
    );
  });

  it('lists both currencies without showing unconfirmed paid catalogue numbers', () => {
    for (const plan of plans) {
      expect(plan.prices.map((price) => price.currency)).toEqual([...BILLING_CURRENCIES]);
      for (const price of plan.prices) {
        const catalogue = PLAN_CATALOGUE[plan.code];
        const paid = catalogue.prices.INR !== 0 || catalogue.prices.USD !== 0;
        expect(price.isProposed).toBe(catalogue.proposedPrice || paid);
        expect(price.text).toBe(paid ? 'Not confirmed' : 'Free');
      }
    }
  });

  it('shows the free plan as Free, not as a zero amount', () => {
    const free = plans.find((plan) => PLAN_CATALOGUE[plan.code].prices.INR === 0);
    expect(free?.prices.map((price) => price.text)).toEqual(['Free', 'Free']);
  });

  it('uses the existing catalogue comparison rows without asserting current entitlement', () => {
    for (const plan of plans) {
      expect(plan.limits.map((limit) => limit.key)).toEqual([...ENFORCED_LIMIT_KEYS]);
      for (const limit of plan.limits) {
        expect(limit.title.length).toBeGreaterThan(0);
        expect(limit.text).toMatch(/\d|Unlimited/);
      }
    }
  });

  it('offers no field that could start a purchase or name a current plan', () => {
    for (const plan of plans) {
      expect(plan.purchaseEnabled).toBe(false);
      expect(Object.keys(plan).sort()).toEqual([
        'code',
        'limits',
        'name',
        'prices',
        'purchaseEnabled',
      ]);
    }
  });
});

describe('isNonBlank', () => {
  it.each([
    ['a value', 'user-1', true],
    ['undefined', undefined, false],
    ['an empty string', '', false],
    ['whitespace only', ' \t ', false],
  ])('treats %s correctly', (_name, value, expected) => {
    expect(isNonBlank(value)).toBe(expected);
  });
});

describe('buildSettingsLandingScopeKey', () => {
  const base = {
    userId: 'user-1',
    sessionId: 'session-1',
    sessionUserId: 'user-1',
    clientGeneration: 1,
    focusEpoch: 1,
    memberId: 'member-1',
    workspaceId: 'workspace-1',
    permissions: ['members.view', 'plan.view'],
  };

  it('is stable for the same scope whatever the order of the permissions', () => {
    expect(buildSettingsLandingScopeKey(base)).toBe(
      buildSettingsLandingScopeKey({ ...base, permissions: ['plan.view', 'members.view'] })
    );
  });

  it.each([
    ['user', { userId: 'user-2', sessionUserId: 'user-2' }],
    ['session', { sessionId: 'session-2' }],
    ['client', { clientGeneration: 2 }],
    ['focus', { focusEpoch: 2 }],
    ['member', { memberId: 'member-2' }],
    ['business', { workspaceId: 'workspace-2' }],
    ['no business', { workspaceId: undefined }],
    ['permissions', { permissions: ['members.view'] }],
  ])('differs when the %s differs', (_name, change) => {
    expect(buildSettingsLandingScopeKey({ ...base, ...change })).not.toBe(
      buildSettingsLandingScopeKey(base)
    );
  });
});

describe('isSettingsOpenAllowed', () => {
  const allowed = {
    visitLive: true,
    pressedScopeKey: 'scope-a',
    committedScopeKey: 'scope-a',
    liveScope: { scopeKey: 'scope-a', hrefs: ['/members', '/account-settings'] as never[] },
    href: '/members' as never,
  };

  it('allows a press only when every fact still holds', () => {
    expect(isSettingsOpenAllowed(allowed)).toBe(true);
  });

  it.each([
    ['the visit is gone', { visitLive: false }],
    ['the screen is committed under another scope', { committedScopeKey: 'scope-b' }],
    ['nothing settled is committed', { committedScopeKey: undefined }],
    [
      'the visit committed another scope',
      { liveScope: { scopeKey: 'scope-b', hrefs: ['/members' as never] } },
    ],
    ['the visit was torn down', { liveScope: undefined }],
    ['the destination is no longer offered', { href: '/business-settings' as never }],
  ])('refuses a press when %s', (_name, change) => {
    expect(isSettingsOpenAllowed({ ...allowed, ...change })).toBe(false);
  });
});
