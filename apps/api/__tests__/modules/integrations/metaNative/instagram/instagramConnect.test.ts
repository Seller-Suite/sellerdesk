import {
  checkInstagramConnectAttempt,
  nextInstagramChannelState,
  planInstagramChannelConnect,
} from '../../../../../src/modules/integrations/metaNative/instagram/instagramConnect';
import type { InstagramConnectAttempt } from '../../../../../src/modules/integrations/metaNative/instagram/types';
import { IG_ACCOUNT, IG_OTHER_ACCOUNT, IG_WORKSPACE } from '../../../../utils/instagramFixtures';

const NOW = new Date('2026-12-30T10:00:00.000Z');
const claim = { workspaceId: IG_WORKSPACE, memberId: 'member-1' };
const attempt: InstagramConnectAttempt = {
  id: 'attempt-1',
  workspaceId: IG_WORKSPACE,
  memberId: 'member-1',
  createdAt: new Date(NOW.getTime() - 60_000),
  usedAt: null,
};
const account = { id: IG_ACCOUNT, handle: 'synthetic.shop_01' };
// Plan a connect with a fresh attempt unless a field is overridden.
const plan = (over: Record<string, unknown> = {}) =>
  planInstagramChannelConnect({ attempt, claim, now: NOW, account, existing: null, ...over });

describe('Instagram connect attempt', () => {
  it('accepts a fresh, unused attempt for the same workspace and member', () => {
    expect(checkInstagramConnectAttempt(attempt, claim, NOW)).toEqual({ ok: true });
  });

  it('refuses an attempt at exactly 60 minutes and fails expiry before other rules', () => {
    const old = {
      ...attempt,
      createdAt: new Date(NOW.getTime() - 3_600_000),
      usedAt: NOW,
      memberId: 'someone-else',
    };
    expect(checkInstagramConnectAttempt(old, claim, NOW)).toEqual({ ok: false, reason: 'expired' });
  });

  it('fails closed on unreadable or future-dated times before any other rule', () => {
    const invalid = new Date(Number.NaN);
    const bad = [
      checkInstagramConnectAttempt({ ...attempt, createdAt: invalid }, claim, NOW),
      checkInstagramConnectAttempt(attempt, claim, invalid),
      checkInstagramConnectAttempt(
        { ...attempt, createdAt: new Date(NOW.getTime() + 1) },
        claim,
        NOW
      ),
      checkInstagramConnectAttempt(
        { ...attempt, createdAt: new Date(NOW.getTime() + 86_400_000), usedAt: NOW },
        { ...claim, memberId: 'other' },
        NOW
      ),
    ];
    for (const result of bad) expect(result).toEqual({ ok: false, reason: 'invalid_attempt' });
    expect(plan({ attempt: { ...attempt, createdAt: invalid } })).toEqual({
      ok: false,
      reason: 'invalid_attempt',
    });
    expect(checkInstagramConnectAttempt({ ...attempt, createdAt: NOW }, claim, NOW)).toEqual({
      ok: true,
    });
  });

  it('refuses a replayed attempt and cross-tenant or cross-member claims', () => {
    expect(checkInstagramConnectAttempt({ ...attempt, usedAt: NOW }, claim, NOW)).toEqual({
      ok: false,
      reason: 'already_used',
    });
    expect(checkInstagramConnectAttempt(attempt, { ...claim, workspaceId: 'other' }, NOW)).toEqual({
      ok: false,
      reason: 'wrong_workspace',
    });
    expect(checkInstagramConnectAttempt(attempt, { ...claim, memberId: 'other' }, NOW)).toEqual({
      ok: false,
      reason: 'wrong_member',
    });
  });
});

describe('planInstagramChannelConnect', () => {
  it('plans a new connected channel without any credential field', () => {
    const result = plan();
    expect(result).toEqual({
      ok: true,
      action: 'create',
      channel: {
        type: 'instagram',
        providerIdentityRef: IG_ACCOUNT,
        handle: 'synthetic.shop_01',
        status: 'connected',
        statusReason: null,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/token|secret/i);
  });

  it('reconnects only the same account and refuses a different one', () => {
    expect(plan({ existing: { providerIdentityRef: IG_ACCOUNT } })).toMatchObject({
      ok: true,
      action: 'reconnect',
    });
    expect(plan({ existing: { providerIdentityRef: IG_OTHER_ACCOUNT } })).toEqual({
      ok: false,
      reason: 'wrong_account',
    });
  });

  it('rejects malformed account ids and handles', () => {
    for (const bad of [
      { id: 'abc', handle: 'ok' },
      { id: '', handle: 'ok' },
      { id: '1'.repeat(33), handle: 'ok' },
      { id: IG_ACCOUNT, handle: 'has space' },
      { id: IG_ACCOUNT, handle: '' },
      { id: IG_ACCOUNT, handle: 'x'.repeat(31) },
    ])
      expect(plan({ account: bad })).toEqual({ ok: false, reason: 'invalid_account' });
  });

  it('applies the attempt rules before reading the account', () => {
    expect(
      plan({ attempt: { ...attempt, usedAt: NOW }, account: { id: 'x', handle: '' } })
    ).toEqual({
      ok: false,
      reason: 'already_used',
    });
  });
});

describe('nextInstagramChannelState', () => {
  it('moves through connect, auth failure, reconnect and disconnect', () => {
    expect(nextInstagramChannelState('connecting', 'connect_succeeded')).toBe('connected');
    expect(nextInstagramChannelState('connecting', 'connect_failed')).toBe('error');
    for (const event of ['auth_error', 'token_expired', 'refresh_failed'] as const)
      expect(nextInstagramChannelState('connected', event)).toBe('reauthorization_required');
    expect(nextInstagramChannelState('reauthorization_required', 'connect_succeeded')).toBe(
      'connected'
    );
    expect(nextInstagramChannelState('connected', 'disconnect')).toBe('disconnected');
  });

  it('refuses events that are not valid from the current state', () => {
    expect(nextInstagramChannelState('disconnected', 'auth_error')).toBeNull();
    expect(nextInstagramChannelState('connected', 'connect_succeeded')).toBeNull();
    expect(nextInstagramChannelState('error', 'token_expired')).toBeNull();
  });
});
