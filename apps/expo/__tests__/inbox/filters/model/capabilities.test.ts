import {
  InboxTab,
  inboxConversationSearchRequestSchema,
  inboxConversationsRequestSchema,
} from '@repo/contracts';

import {
  checkInboxRoster,
  readInboxFilterContract,
  resolveInboxFilterCapabilities,
  validateInboxFilterSelection,
} from '@/inbox/filters/model/capabilities';
import type {
  InboxFilterContract,
  InboxRosterEntry,
  InboxRosterRead,
} from '@/inbox/filters/model/types';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const SCOPE_KEY = 'scope-user-1-workspace-1';
const CHANNEL_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CHANNEL_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** A complete, well-formed roster read for this workspace and scope. */
function roster(items: readonly InboxRosterEntry[], overrides: Partial<InboxRosterRead> = {}) {
  return { workspaceId: WORKSPACE_ID, scopeKey: SCOPE_KEY, items, cursor: null, ...overrides };
}

const CHANNELS = roster([
  { id: CHANNEL_A, label: 'TEST-ONLY WhatsApp' },
  { id: CHANNEL_B, label: 'TEST-ONLY Instagram' },
]);
const MEMBERS = roster([{ id: MEMBER_A, label: 'TEST-ONLY Asha' }]);

/** Resolves capabilities for this workspace and scope. */
function resolve(
  contract: InboxFilterContract,
  rosters?: Parameters<typeof resolveInboxFilterCapabilities>[0]['rosters']
) {
  return resolveInboxFilterCapabilities({
    contract,
    workspaceId: WORKSPACE_ID,
    scopeKey: SCOPE_KEY,
    rosters,
  });
}

/** A synthetic contract: the real keys plus whatever a test adds to the list and search schemas. */
function contractWith(extraList: string[] = [], extraSearch: string[] = []): InboxFilterContract {
  const real = readInboxFilterContract();
  return {
    listKeys: [...real.listKeys, ...extraList],
    searchKeys: [...real.searchKeys, ...extraSearch],
  };
}

describe('the real strict contracts (tripwire)', () => {
  it('accepts exactly the supported keys on both the list and the search request', () => {
    const contract = readInboxFilterContract();
    expect([...contract.listKeys].sort()).toEqual(
      ['channelId', 'cursor', 'from', 'limit', 'q', 'tab', 'to'].sort()
    );
    expect([...contract.searchKeys].sort()).toEqual(
      ['channelId', 'cursor', 'from', 'limit', 'q', 'tab', 'to'].sort()
    );
  });

  it('has no assignee, label, priority or status filter, so none can be offered today', () => {
    const contract = readInboxFilterContract();
    for (const key of ['assigneeId', 'assigneeMemberId', 'label', 'priority', 'status'])
      for (const keys of [contract.listKeys, contract.searchKeys]) expect(keys).not.toContain(key);
  });

  it('keeps exactly the four main tabs and refuses guessed ones on both requests', () => {
    expect(Object.values(InboxTab)).toEqual(['all', 'unread', 'needs_action', 'resolved']);
    for (const tab of ['open', 'pending', 'mine', 'snoozed', 'assigned', 'Resolved']) {
      expect(inboxConversationsRequestSchema.safeParse({ tab }).success).toBe(false);
      expect(inboxConversationSearchRequestSchema.safeParse({ q: 'maya', tab }).success).toBe(
        false
      );
    }
  });

  it('refuses a guessed status, mine or snoozed key and never guesses a search shape', () => {
    for (const key of ['status', 'mine', 'snoozed', 'assigned', 'search', 'query'])
      expect(inboxConversationsRequestSchema.safeParse({ [key]: 'x' }).success).toBe(false);
    expect(inboxConversationSearchRequestSchema.safeParse({ query: 'maya' }).success).toBe(false);
    expect(inboxConversationSearchRequestSchema.safeParse({ q: 'ab' }).success).toBe(false);
    expect(inboxConversationSearchRequestSchema.safeParse({ q: 'a'.repeat(101) }).success).toBe(
      false
    );
  });
});

describe('resolveInboxFilterCapabilities with the real contract', () => {
  it('offers dates, and holds the channel back until a roster proves it', () => {
    const capabilities = resolve(readInboxFilterContract());
    expect(capabilities.dateRange).toEqual({ supported: true });
    expect(capabilities.channel).toEqual({ supported: false, reason: 'roster_missing' });
    expect(capabilities.assignee).toEqual({ supported: false, reason: 'contract_lacks_filter' });
    expect(capabilities.channelOptions).toEqual([]);
    expect(capabilities.assigneeOptions).toEqual([]);
    expect(Object.keys(capabilities).sort()).toEqual(
      ['assignee', 'assigneeOptions', 'channel', 'channelOptions', 'dateRange'].sort()
    );
  });

  it('offers the channel only with an authoritative roster for this workspace and scope', () => {
    const capabilities = resolve(readInboxFilterContract(), { channel: CHANNELS });
    expect(capabilities.channel).toEqual({ supported: true });
    expect(capabilities.channelOptions.map((entry) => entry.id)).toEqual([CHANNEL_A, CHANNEL_B]);
  });

  it('never offers the assignee, even with a perfect member roster, while the contract lacks it', () => {
    const capabilities = resolve(readInboxFilterContract(), { assignee: MEMBERS });
    expect(capabilities.assignee).toEqual({ supported: false, reason: 'contract_lacks_filter' });
    expect(capabilities.assigneeOptions).toEqual([]);
  });

  it('refuses a roster from another workspace or scope, or one that is partial, malformed or duplicated', () => {
    const contract = readInboxFilterContract();
    const cases: [string, InboxRosterRead, string][] = [
      ['workspace', roster(CHANNELS.items, { workspaceId: OTHER_WORKSPACE_ID }), 'wrong_workspace'],
      ['scope', roster(CHANNELS.items, { scopeKey: 'another-visit' }), 'wrong_scope'],
      ['partial', roster(CHANNELS.items, { cursor: 'abc' }), 'incomplete'],
      ['bad id', roster([{ id: 'not-a-uuid', label: 'TEST-ONLY X' }]), 'invalid_entry'],
      ['blank label', roster([{ id: CHANNEL_A, label: '   ' }]), 'invalid_entry'],
      ['long label', roster([{ id: CHANNEL_A, label: 'x'.repeat(121) }]), 'invalid_entry'],
      [
        'duplicate',
        roster([
          { id: CHANNEL_A, label: 'TEST-ONLY One' },
          { id: CHANNEL_A.toUpperCase(), label: 'TEST-ONLY Two' },
        ]),
        'duplicate_entry',
      ],
    ];
    for (const [, bad, problem] of cases) {
      const capabilities = resolve(contract, { channel: bad });
      expect(capabilities.channel).toEqual({
        supported: false,
        reason: 'roster_rejected',
        problem,
      });
      expect(capabilities.channelOptions).toEqual([]);
    }
  });

  it('does not offer a filter whose roster is empty, because there is nothing to choose', () => {
    expect(resolve(readInboxFilterContract(), { channel: roster([]) }).channel).toEqual({
      supported: false,
      reason: 'roster_missing',
    });
  });
});

describe('resolveInboxFilterCapabilities with a synthetic contract', () => {
  it('offers the assignee only when both the list and the search accept it and a roster proves it', () => {
    const accepted = contractWith(['assigneeId'], ['assigneeId']);
    expect(resolve(accepted).assignee).toEqual({ supported: false, reason: 'roster_missing' });
    const offered = resolve(accepted, { assignee: MEMBERS });
    expect(offered.assignee).toEqual({ supported: true });
    expect(offered.assigneeOptions).toEqual([{ id: MEMBER_A, label: 'TEST-ONLY Asha' }]);
  });

  it('refuses a filter that only one of the two reads accepts', () => {
    expect(resolve(contractWith(['assigneeId'], []), { assignee: MEMBERS }).assignee).toEqual({
      supported: false,
      reason: 'contract_lacks_filter',
    });
    expect(resolve(contractWith([], ['assigneeId']), { assignee: MEMBERS }).assignee).toEqual({
      supported: false,
      reason: 'contract_lacks_filter',
    });
  });

  it('drops the date range when either date key is missing from either read', () => {
    const real = readInboxFilterContract();
    const without = (keys: readonly string[], key: string) => keys.filter((k) => k !== key);
    expect(
      resolve({ listKeys: without(real.listKeys, 'to'), searchKeys: real.searchKeys }).dateRange
    ).toEqual({ supported: false, reason: 'contract_lacks_filter' });
    expect(
      resolve({ listKeys: real.listKeys, searchKeys: without(real.searchKeys, 'from') }).dateRange
    ).toEqual({ supported: false, reason: 'contract_lacks_filter' });
  });
});

describe('checkInboxRoster', () => {
  it('returns trimmed entries in order for a good roster', () => {
    const checked = checkInboxRoster(roster([{ id: CHANNEL_A, label: '  TEST-ONLY Shop ' }]), {
      workspaceId: WORKSPACE_ID,
      scopeKey: SCOPE_KEY,
    });
    expect(checked).toEqual({ ok: true, entries: [{ id: CHANNEL_A, label: 'TEST-ONLY Shop' }] });
  });

  it('refuses entries whose id or label are not strings', () => {
    const bad = roster([{ id: 5, label: 'TEST-ONLY X' } as unknown as InboxRosterEntry]);
    expect(checkInboxRoster(bad, { workspaceId: WORKSPACE_ID, scopeKey: SCOPE_KEY })).toEqual({
      ok: false,
      problem: 'invalid_entry',
    });
    const noLabel = roster([{ id: CHANNEL_A, label: 7 } as unknown as InboxRosterEntry]);
    expect(checkInboxRoster(noLabel, { workspaceId: WORKSPACE_ID, scopeKey: SCOPE_KEY })).toEqual({
      ok: false,
      problem: 'invalid_entry',
    });
  });
});

describe('validateInboxFilterSelection', () => {
  const real = readInboxFilterContract();
  const datesOnly = resolve(real);
  const withChannel = resolve(real, { channel: CHANNELS });

  it('accepts real, ordered dates and nothing else', () => {
    expect(
      validateInboxFilterSelection({ from: '2026-01-01', to: '2026-02-01' }, datesOnly)
    ).toEqual({
      ok: true,
      value: { from: '2026-01-01', to: '2026-02-01' },
    });
    expect(validateInboxFilterSelection({}, datesOnly)).toEqual({ ok: true, value: {} });
    expect(validateInboxFilterSelection({ from: undefined }, datesOnly)).toEqual({
      ok: true,
      value: {},
    });
  });

  it('refuses impossible, non-string and unordered dates', () => {
    expect(validateInboxFilterSelection({ from: '2026-02-30' }, datesOnly)).toEqual({
      ok: false,
      errors: { from: 'invalid_date' },
    });
    expect(validateInboxFilterSelection({ to: 20260201 }, datesOnly)).toEqual({
      ok: false,
      errors: { to: 'invalid_date' },
    });
    expect(
      validateInboxFilterSelection({ from: '2026-02-01', to: '2026-02-01' }, datesOnly)
    ).toEqual({ ok: false, errors: { to: 'invalid_range' } });
  });

  it('refuses a channel while no roster proves it, and anything guessed or P1', () => {
    for (const key of [
      'channelId',
      'assigneeId',
      'label',
      'priority',
      'status',
      'mine',
      'snoozed',
      'tab',
      'q',
    ])
      expect(validateInboxFilterSelection({ [key]: CHANNEL_A }, datesOnly)).toEqual({
        ok: false,
        errors: { [key]: 'unsupported_filter' },
      });
  });

  it('accepts a channel only from the roster, ignoring letter case, and refuses any other id', () => {
    expect(
      validateInboxFilterSelection(
        { channelId: CHANNEL_A.toUpperCase(), from: '2026-01-01' },
        withChannel
      )
    ).toEqual({ ok: true, value: { channelId: CHANNEL_A, from: '2026-01-01' } });
    expect(validateInboxFilterSelection({ channelId: OTHER_WORKSPACE_ID }, withChannel)).toEqual({
      ok: false,
      errors: { channelId: 'not_in_roster' },
    });
    expect(validateInboxFilterSelection({ channelId: 5 }, withChannel)).toEqual({
      ok: false,
      errors: { channelId: 'not_in_roster' },
    });
  });

  it('reports every problem at once and yields no request part', () => {
    expect(
      validateInboxFilterSelection(
        { channelId: OTHER_WORKSPACE_ID, from: 'soon', status: 'open' },
        withChannel
      )
    ).toEqual({
      ok: false,
      errors: { channelId: 'not_in_roster', from: 'invalid_date', status: 'unsupported_filter' },
    });
  });

  it('only ever yields a part that both real strict requests accept', () => {
    const checked = validateInboxFilterSelection(
      { channelId: CHANNEL_B, from: '2026-01-01', to: '2026-03-01' },
      withChannel
    );
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(inboxConversationsRequestSchema.safeParse(checked.value).success).toBe(true);
    expect(
      inboxConversationSearchRequestSchema.safeParse({ q: 'maya', ...checked.value }).success
    ).toBe(true);
  });

  it('offers an assignee only under a synthetic contract and roster, and still ties it to the roster', () => {
    const capabilities = resolve(contractWith(['assigneeId'], ['assigneeId']), {
      assignee: MEMBERS,
    });
    expect(
      validateInboxFilterSelection({ assigneeId: MEMBER_A.toUpperCase() }, capabilities)
    ).toEqual({
      ok: true,
      value: { assigneeId: MEMBER_A },
    });
    expect(validateInboxFilterSelection({ assigneeId: CHANNEL_A }, capabilities)).toEqual({
      ok: false,
      errors: { assigneeId: 'not_in_roster' },
    });
  });
});
