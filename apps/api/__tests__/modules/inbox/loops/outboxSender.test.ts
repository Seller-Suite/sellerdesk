import {
  abandonStale,
  claimOutbox,
  classify,
  credentialContext,
  sendOne,
  startOutboxSender,
} from '../../../../src/modules/inbox/loops/outboxSender';
import { delivery } from '../../../../src/modules/inbox/messages';
import { argsOf, createFakeDatabase } from '../../../utils/fakeDatabase';

jest.mock('../../../../src/modules/inbox/messages');

const now = new Date();
const row = {
  id: 'o',
  workspaceId: 'w',
  inboxMessageId: 'm',
  kind: 'text',
  attempts: 1,
  createdAt: now,
  requestPayload: { content: 'Hi' },
};
const templateRow = {
  ...row,
  kind: 'template',
  requestPayload: { name: 'welcome', language: 'en', params: ['Asha'] },
  templateName: 'welcome',
  templateLanguage: 'en',
};
const channel = { id: 'c', type: 'whatsapp', status: 'connected', providerIdentityRef: '123' };
const context = {
  lastIncomingAt: now,
  identityRef: '919999999999',
  phone: '+919999999999',
  hold: false,
};
const credential = { id: 'k', token: 'enc' };
const claim = [[{ id: 'o' }], [row]];
const channelLock = [[{ channelId: 'c' }], [channel], [{ id: 'm' }]];
const live = [{ id: 'o' }];

// Queue the reads of a prepare transaction that passes every gate.
const prepareReads = (...overrides: unknown[][]) => [
  ...channelLock,
  live,
  [],
  [context],
  ...overrides,
  [credential],
];
const dispatchReads = [...channelLock, live, [], [context], live];
const prepared = (...overrides: unknown[][]) => [...prepareReads(...overrides), ...dispatchReads];
const secrets = { decrypt: jest.fn(() => 'SYNTHETIC_token') };
const provider = jest.fn();
beforeEach(() => {
  jest.resetAllMocks();
  secrets.decrypt.mockReturnValue('SYNTHETIC_token');
});

describe('classify', () => {
  it.each([
    [{ type: 'budget', safeMessage: 'rate_limited' }, { kind: 'deferred' }],
    [{ type: 'budget', safeMessage: 'service_unavailable' }, { kind: 'deferred' }],
    [
      { type: 'graph', safeMessage: 'rate_limited' },
      { kind: 'failed', code: 'rate_limited' },
    ],
    [
      { type: 'graph', safeMessage: 'channel_disconnected' },
      { kind: 'failed', code: 'channel_disconnected' },
    ],
    [
      { type: 'graph', safeMessage: 'provider_rejected' },
      { kind: 'failed', code: 'provider_rejected' },
    ],
    [
      { type: 'graph', safeMessage: 'validation_failed' },
      { kind: 'failed', code: 'validation_failed' },
    ],
    [{ type: 'graph', safeMessage: 'unknown_outcome' }, { kind: 'ambiguous' }],
    [{ type: 'graph', safeMessage: 'provider_unavailable' }, { kind: 'ambiguous' }],
    [new Error('socket hang up'), { kind: 'ambiguous' }],
    [null, { kind: 'ambiguous' }],
    ['text', { kind: 'ambiguous' }],
  ])('classifies %j', (error, outcome) => {
    expect(classify(error)).toEqual(outcome);
  });
});

describe('credential context', () => {
  it('binds the token to its workspace, table, column and row', () => {
    expect(credentialContext('w', 'k')).toEqual({
      workspaceId: 'w',
      table: 'inbox_channel_credentials',
      column: 'access_token_enc',
      rowId: 'k',
    });
  });
});

describe('claimOutbox', () => {
  it('claims one row as sending and increments the fencing attempt', async () => {
    const { db, calls } = createFakeDatabase(claim);
    expect(await claimOutbox(db, 30)).toBe(row);
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ status: 'sending' });
    expect(argsOf(calls, 'for')[0]).toEqual(['update', { skipLocked: true }]);
  });
  it('returns nothing when no row is ready', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    expect(await claimOutbox(db)).toBeUndefined();
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });
});

describe('sendOne', () => {
  it('does nothing without work', async () => {
    const { db } = createFakeDatabase([[]]);
    expect(await sendOne({ db, secrets, provider })).toBe(false);
    expect(provider).not.toHaveBeenCalled();
  });

  it('refuses a hold set after preparation and logs only committed closed failure', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const { db } = createFakeDatabase([
        ...claim,
        ...prepareReads(),
        ...channelLock,
        live,
        [],
        [{ ...context, hold: true }],
        [{ id: 'o' }],
        [],
        [],
      ]);
      expect(await sendOne({ db, secrets, provider })).toBe(true);
      expect(provider).not.toHaveBeenCalled();
      expect(info.mock.calls).toEqual([['inbox.send.failed', { code: 'validation_failed' }]]);
    } finally {
      info.mockRestore();
    }
  });

  it('refuses a retired claim after preparation without telemetry', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const { db } = createFakeDatabase([...claim, ...prepareReads(), ...channelLock, []]);
      await sendOne({ db, secrets, provider });
      expect(provider).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  it('refuses a claim that expires during the final identity check without telemetry', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      const { db } = createFakeDatabase([
        ...claim,
        ...prepareReads(),
        ...channelLock,
        live,
        [],
        [context],
        [],
      ]);
      expect(await sendOne({ db, secrets, provider })).toBe(true);
      expect(provider).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    } finally {
      info.mockRestore();
    }
  });

  it('emits only request-free attempt, age and committed failure metrics', async () => {
    const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      provider.mockRejectedValue({
        type: 'graph',
        safeMessage: 'provider_rejected',
        private: 'secret',
      });
      const { db } = createFakeDatabase([
        ...claim,
        ...prepared(),
        ...channelLock,
        live,
        [{ id: 'o' }],
        [],
        [],
      ]);
      await sendOne({ db, secrets, provider });
      expect(info.mock.calls).toEqual([
        ['inbox.outbox.pending_age_s', { value: expect.any(Number) }],
        ['inbox.send.attempted'],
        ['inbox.send.failed', { code: 'provider_rejected' }],
      ]);
      expect(info.mock.calls[0]?.[1].value).toBeGreaterThanOrEqual(0);
      expect(info.mock.invocationCallOrder[1]).toBeLessThan(provider.mock.invocationCallOrder[0]!);
    } finally {
      info.mockRestore();
    }
  });

  it.each([
    [{ type: 'budget', safeMessage: 'rate_limited' }, [...channelLock, live, [{ id: 'o' }], []]],
    [{ type: 'graph', safeMessage: 'provider_rejected' }, [...channelLock, []]],
    [{ type: 'graph', safeMessage: 'unknown_outcome' }, []],
  ])(
    'does not count a deferred, retired or ambiguous attempt as a failure',
    async (error, settleReads) => {
      const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
      try {
        provider.mockRejectedValue(error);
        const futureRow = { ...row, createdAt: new Date(Date.now() + 60_000) };
        const { db } = createFakeDatabase([
          [{ id: 'o' }],
          [futureRow],
          ...prepared(),
          ...settleReads,
        ]);
        await sendOne({ db, secrets, provider });
        expect(info.mock.calls).toEqual([
          ['inbox.outbox.pending_age_s', { value: 0 }],
          ['inbox.send.attempted'],
        ]);
      } finally {
        info.mockRestore();
      }
    }
  );

  it('sends text and records the provider id through the shared delivery rules', async () => {
    provider.mockResolvedValue({ providerMessageId: 'wamid.1' });
    const { db } = createFakeDatabase([...claim, ...prepared(), ...channelLock]);
    expect(await sendOne({ db, secrets, provider })).toBe(true);
    expect(provider).toHaveBeenCalledWith({
      workspaceId: 'w',
      channelId: 'c',
      phoneNumberId: '123',
      token: 'SYNTHETIC_token',
      to: '919999999999',
      payload: { kind: 'text', content: 'Hi' },
    });
    expect(secrets.decrypt).toHaveBeenCalledWith('enc', credentialContext('w', 'k'));
    // The attempt number lets delivery() tie the provider id to this attempt.
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'sent',
      'wamid.1',
      undefined,
      1
    );
  });

  it('records a completed call for its own attempt even after a newer attempt claimed the row', async () => {
    provider.mockResolvedValue({ providerMessageId: 'wamid.1' });
    const { db } = createFakeDatabase([
      [{ id: 'o' }],
      [{ ...row, attempts: 3 }],
      ...prepared(),
      ...channelLock,
    ]);
    await sendOne({ db, secrets, provider });
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'sent',
      'wamid.1',
      undefined,
      3
    );
  });

  it('binds approved template parameters to components', async () => {
    provider.mockResolvedValue({ providerMessageId: 'wamid.2' });
    const { db } = createFakeDatabase([
      [{ id: 'o' }],
      [templateRow],
      ...prepared([{ components: [{ type: 'BODY', text: 'Hi {{1}}' }] }]),
      ...channelLock,
    ]);
    await sendOne({ db, secrets, provider });
    expect(provider.mock.calls[0]![0].payload).toEqual({
      kind: 'template',
      name: 'welcome',
      language: 'en',
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] }],
    });
  });

  it.each([
    ['a lost lease', [...channelLock, []], undefined, undefined],
    [
      'a disconnected channel',
      [...channelLock, live, [], [context], [{ id: 'o' }], [], []],
      'channel_disconnected',
      { ...channel, status: 'disconnected' },
    ],
    [
      'an Instagram channel',
      [...channelLock, live, [], [context], [{ id: 'o' }], [], []],
      'validation_failed',
      { ...channel, type: 'instagram' },
    ],
    [
      'a missing contact',
      [...channelLock, live, [], [], [{ id: 'o' }], [], []],
      'validation_failed',
      undefined,
    ],
    [
      'a phone mismatch',
      [...channelLock, live, [], [{ ...context, phone: '+1' }], [{ id: 'o' }], [], []],
      'validation_failed',
      undefined,
    ],
    [
      'a held identity',
      [...channelLock, live, [], [{ ...context, hold: true }], [{ id: 'o' }], [], []],
      'validation_failed',
      undefined,
    ],
    [
      'an expired window',
      [
        ...channelLock,
        live,
        [],
        [{ ...context, lastIncomingAt: new Date(0) }],
        [{ id: 'o' }],
        [],
        [],
      ],
      'window_expired',
      undefined,
    ],
    [
      'no incoming message',
      [...channelLock, live, [], [{ ...context, lastIncomingAt: null }], [{ id: 'o' }], [], []],
      'window_expired',
      undefined,
    ],
    [
      'no credential',
      [...channelLock, live, [], [context], [], [{ id: 'o' }], [], []],
      'channel_disconnected',
      undefined,
    ],
  ] as [string, unknown[][], string | undefined, object?][])(
    'stops before the provider on %s',
    async (_name, queue, code, override) => {
      const results =
        override !== undefined ? [[{ channelId: 'c' }], [override], ...queue.slice(2)] : queue;
      const { db, calls } = createFakeDatabase([...claim, ...results]);
      expect(await sendOne({ db, secrets, provider })).toBe(true);
      expect(provider).not.toHaveBeenCalled();
      const sets = argsOf(calls, 'set').slice(1);
      expect(sets).toHaveLength(code ? 2 : 0);
      if (code) {
        // The fenced outbox row is updated first, then the message.
        expect(sets[0]?.[0]).toMatchObject({ status: 'failed', lastErrorCode: code });
        expect(sets[1]?.[0]).toMatchObject({ deliveryStatus: 'failed', providerErrorCode: code });
      }
    }
  );

  it('fails a stored payload that is missing', async () => {
    const { db, calls } = createFakeDatabase([
      [{ id: 'o' }],
      [{ ...row, requestPayload: null }],
      ...channelLock,
      live,
      [],
      [context],
      [{ id: 'o' }],
      [],
    ]);
    await sendOne({ db, secrets, provider });
    expect(argsOf(calls, 'set')[2]?.[0]).toMatchObject({ providerErrorCode: 'validation_failed' });
  });

  it('fails templates that are no longer approved or whose parameters no longer fit', async () => {
    for (const [approved, code] of [
      [[], 'template_not_approved'],
      [[{ components: [{ type: 'BODY', text: 'No slots' }] }], 'validation_failed'],
    ] as const) {
      const { db, calls } = createFakeDatabase([
        [{ id: 'o' }],
        [templateRow],
        ...channelLock,
        live,
        [],
        [context],
        approved,
        [{ id: 'o' }],
        [],
      ]);
      await sendOne({ db, secrets, provider });
      expect(argsOf(calls, 'set')[2]?.[0]).toMatchObject({ providerErrorCode: code });
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it('fails an undecryptable credential as a disconnected channel', async () => {
    secrets.decrypt.mockImplementation(() => {
      throw new Error('decrypt_failed');
    });
    const { db, calls } = createFakeDatabase([...claim, ...prepareReads(), [{ id: 'o' }], [], []]);
    await sendOne({ db, secrets, provider });
    expect(argsOf(calls, 'set')[2]?.[0]).toMatchObject({
      providerErrorCode: 'channel_disconnected',
    });
    expect(provider).not.toHaveBeenCalled();
  });

  it('defers a local budget refusal with a capped backoff and no message change', async () => {
    provider.mockRejectedValue({ type: 'budget', httpStatus: 429, safeMessage: 'rate_limited' });
    for (const attempts of [1, 99]) {
      const { db, calls } = createFakeDatabase([
        [{ id: 'o' }],
        [{ ...row, attempts }],
        ...prepared(),
        ...channelLock,
        live,
        [{ id: 'o' }],
        [],
      ]);
      await sendOne({ db, secrets, provider });
      const sets = argsOf(calls, 'set').slice(1);
      expect(sets).toHaveLength(1);
      expect(sets[0]?.[0]).toMatchObject({ status: 'pending' });
      expect(delivery).not.toHaveBeenCalled();
    }
  });

  it('settles a deferred send on an earlier accepted attempt so the next tick sends nothing', async () => {
    provider.mockRejectedValue({ type: 'budget', httpStatus: 429, safeMessage: 'rate_limited' });
    const accepted = { status: 'delivered', providerMessageId: 'wamid.0', attempt: 1 };
    const { db } = createFakeDatabase([
      ...claim,
      ...prepared(),
      ...channelLock,
      live,
      [{ id: 'o' }],
      [accepted],
    ]);
    await sendOne({ db, secrets, provider });
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'delivered',
      'wamid.0',
      undefined,
      1
    );
  });

  it('keeps a lost lease from adopting anything after a budget refusal', async () => {
    provider.mockRejectedValue({ type: 'budget', httpStatus: 429, safeMessage: 'rate_limited' });
    const { db } = createFakeDatabase([...claim, ...prepared(), ...channelLock, live, []]);
    await sendOne({ db, secrets, provider });
    expect(delivery).not.toHaveBeenCalled();
  });

  it('does not call the provider when an earlier attempt was already accepted', async () => {
    const accepted = { status: 'sent', providerMessageId: 'wamid.0', attempt: 1 };
    const { db } = createFakeDatabase([
      ...claim,
      ...channelLock,
      live,
      [accepted],
      [{ id: 'o' }],
      [accepted],
    ]);
    expect(await sendOne({ db, secrets, provider })).toBe(true);
    expect(provider).not.toHaveBeenCalled();
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'sent',
      'wamid.0',
      undefined,
      1
    );
  });

  it('records a provider throttle as a failed send that keeps its payload', async () => {
    provider.mockRejectedValue({ type: 'graph', httpStatus: 429, safeMessage: 'rate_limited' });
    const { db, calls } = createFakeDatabase([
      ...claim,
      ...prepared(),
      ...channelLock,
      live,
      [{ id: 'o' }],
      [],
    ]);
    await sendOne({ db, secrets, provider });
    const sets = argsOf(calls, 'set').slice(1);
    expect(sets[0]?.[0]).toMatchObject({ status: 'failed', lastErrorCode: 'rate_limited' });
    expect(sets[0]?.[0]).not.toHaveProperty('requestPayload');
  });

  it('leaves the message untouched when the lease expires before the fenced outbox update', async () => {
    provider.mockRejectedValue({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    const { db, calls } = createFakeDatabase([...claim, ...prepared(), ...channelLock, live, []]);
    await sendOne({ db, secrets, provider });
    const sets = argsOf(calls, 'set').slice(1);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.[0]).toMatchObject({ status: 'failed', lastErrorCode: 'provider_rejected' });
    expect(sets[0]?.[0]).not.toHaveProperty('deliveryStatus');
  });

  it('settles on an earlier accepted attempt instead of failing the message', async () => {
    provider.mockRejectedValue({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    const accepted = { status: 'delivered', providerMessageId: 'wamid.0', attempt: 1 };
    const { db, calls } = createFakeDatabase([
      ...claim,
      ...prepared(),
      ...channelLock,
      live,
      [{ id: 'o' }],
      [accepted],
    ]);
    await sendOne({ db, secrets, provider });
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'delivered',
      'wamid.0',
      undefined,
      1
    );
    expect(argsOf(calls, 'set').slice(1)).toHaveLength(1);
  });

  it('fails a template whose stored identity differs from the retained metadata', async () => {
    const { db, calls } = createFakeDatabase([
      [{ id: 'o' }],
      [{ ...templateRow, templateName: 'other' }],
      ...channelLock,
      live,
      [],
      [context],
      [{ id: 'o' }],
      [],
    ]);
    await sendOne({ db, secrets, provider });
    expect(argsOf(calls, 'set')[2]?.[0]).toMatchObject({ providerErrorCode: 'validation_failed' });
    expect(provider).not.toHaveBeenCalled();
  });

  it('ignores a failure or deferral from a superseded attempt', async () => {
    provider.mockRejectedValue({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    const { db, calls } = createFakeDatabase([...claim, ...prepared(), ...channelLock, []]);
    await sendOne({ db, secrets, provider });
    expect(argsOf(calls, 'set')).toHaveLength(1);
  });

  it('leaves an ambiguous outcome untouched so it is never resent', async () => {
    provider.mockRejectedValue({ type: 'graph', httpStatus: 0, safeMessage: 'unknown_outcome' });
    const { db, calls } = createFakeDatabase([...claim, ...prepared()]);
    expect(await sendOne({ db, secrets, provider })).toBe(true);
    expect(argsOf(calls, 'set')).toHaveLength(1);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('retries recording a completed send once, but not a failure', async () => {
    provider.mockResolvedValue({ providerMessageId: 'wamid.1' });
    const failing = createFakeDatabase([
      ...claim,
      ...prepared(),
      new Error('db down'),
      ...channelLock,
    ]);
    await sendOne({ db: failing.db, secrets, provider });
    expect(delivery).toHaveBeenCalledTimes(1);
    provider.mockRejectedValue({
      type: 'graph',
      httpStatus: 400,
      safeMessage: 'provider_rejected',
    });
    const refused = createFakeDatabase([...claim, ...prepared(), new Error('db down')]);
    await expect(sendOne({ db: refused.db, secrets, provider })).rejects.toThrow('db down');
  });
});

describe('abandonStale', () => {
  const stale = [{ id: 'o', workspaceId: 'w', inboxMessageId: 'm' }];
  it('abandons an expired lease with its message flag and drops the payload', async () => {
    const { db, calls } = createFakeDatabase([stale, ...channelLock, [{ id: 'o' }], [], []]);
    expect(await abandonStale(db)).toBe(1);
    const sets = argsOf(calls, 'set');
    expect(sets[0]?.[0]).toMatchObject({
      status: 'abandoned',
      lastErrorCode: 'unknown_outcome',
      requestPayload: null,
    });
    expect(sets[1]?.[0]).toMatchObject({ sendAbandoned: true });
  });
  it('settles an abandoned attempt on an earlier accepted one', async () => {
    const accepted = { status: 'sent', providerMessageId: 'wamid.0', attempt: 1 };
    const { db } = createFakeDatabase([stale, ...channelLock, [{ id: 'o' }], [], [accepted]]);
    expect(await abandonStale(db)).toBe(1);
    expect(delivery).toHaveBeenCalledWith(
      'w',
      expect.anything(),
      'm',
      'sent',
      'wamid.0',
      undefined,
      1
    );
  });
  it('skips a row that was settled meanwhile', async () => {
    const { db, calls } = createFakeDatabase([stale, ...channelLock, []]);
    expect(await abandonStale(db)).toBe(0);
    expect(argsOf(calls, 'set')).toHaveLength(1);
  });
  it('does nothing without stale rows', async () => {
    expect(await abandonStale(createFakeDatabase([[]]).db)).toBe(0);
  });
});

describe('startOutboxSender', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  it('polls, sweeps and awaits the in-flight iteration on stop', async () => {
    const { db, calls } = createFakeDatabase([[], []]);
    const stop = startOutboxSender({ db, secrets, provider });
    await jest.advanceTimersByTimeAsync(0);
    const stopped = stop();
    await jest.advanceTimersByTimeAsync(1000);
    await stopped;
    expect(argsOf(calls, 'limit').length).toBeGreaterThanOrEqual(2);
  });
  it('logs only fixed strings when claiming or sweeping fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { db } = createFakeDatabase([
      new Error('SYNTHETIC_secret'),
      new Error('SYNTHETIC_secret'),
    ]);
    const stop = startOutboxSender({ db, secrets, provider });
    await jest.advanceTimersByTimeAsync(0);
    const stopped = stop();
    await jest.advanceTimersByTimeAsync(1000);
    await stopped;
    expect(warn.mock.calls).toEqual([['inbox.outbox.send_failed'], ['inbox.outbox.sweep_failed']]);
    warn.mockRestore();
  });
});
