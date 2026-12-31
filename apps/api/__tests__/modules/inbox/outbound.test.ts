import { canonicalHash, canonicalPayload } from '../../../src/modules/inbox/canonical';
import { delivery, submit } from '../../../src/modules/inbox/messages';
import { createOutbound } from '../../../src/modules/inbox/outbound';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const { sendMessage, retryMessage } = createOutbound(true);

jest.mock('../../../src/modules/inbox/messages');
const submitMock = jest.mocked(submit);
const deliveryMock = jest.mocked(delivery);

const WORKSPACE = '10000000-0000-4000-8000-000000000001';
const MEMBER = '10000000-0000-4000-8000-000000000002';
const USER = '10000000-0000-4000-8000-000000000003';
const hashOf = (kind: 'text' | 'template', payload: object) =>
  canonicalHash('t', 'a', USER, kind, false, payload);
const textPayload = { content: 'Hello' };
const templatePayload = { name: 'welcome', language: 'en', content: '', params: ['Asha'] };
const message = {
  id: 'm',
  channelId: 'c',
  kind: 'text',
  isPrivate: false,
  partialDelivery: false,
  sendAbandoned: false,
  senderMemberId: 'a',
  requestHash: hashOf('text', textPayload),
  replayExpiresAt: null,
};
const failedRow = {
  id: 'o',
  memberId: 'a',
  status: 'failed',
  retryBlocked: false,
  partsAccepted: 0,
  requestPayload: textPayload,
  templateName: null,
  templateLanguage: null,
};
const open = {
  channelStatus: 'connected',
  channelType: 'whatsapp',
  lastIncomingAt: new Date(),
  identityRef: '919999999999',
  phone: '+919999999999',
  hold: false,
};
const components = [{ components: [{ type: 'BODY', text: 'Hi {{1}}' }] }];
const request = {
  conversationId: 't',
  messageId: 'm',
  memberId: MEMBER,
  actorUserId: USER,
  permissions: ['inbox.reply' as const],
  acknowledgeDuplicate: false,
};
// Queue the workspace and member locks, target, channel lock, message and outbox reads of the retry transaction; a
// following gate read is preceded by the prior-attempt lookup, which finds none.
const authorised = [[{ status: 'active' }], [{ role: 'agent' }]];
const locked = (msg: object, row: object | undefined, ...rest: unknown[][]) => [
  ...authorised,
  [{ channelId: 'c' }],
  [{ id: 'c' }],
  [msg],
  row ? [row] : [],
  ...(rest.length ? [[], ...rest] : []),
];
// A resupplied original is hashed with the account the sender's member is bound to, so one more read follows the outbox row.
const withSender = (reads: unknown[][], sender: unknown[] = [{ userId: USER }]) => [
  ...reads.slice(0, 6),
  sender,
  ...reads.slice(6),
];
const requeued = [[], [{ id: 'm', deliveryStatus: 'pending' }]];

beforeEach(() => jest.resetAllMocks());

describe('sendMessage', () => {
  const input = { conversationId: 't' } as never;
  it('describes a new send without extra reads', async () => {
    const { db, calls } = createFakeDatabase([]);
    submitMock.mockResolvedValue({ message, replayed: false } as never);
    expect(await sendMessage('w', db, input)).toEqual({
      message,
      replayed: false,
      retryEligible: false,
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['a private note', { ...message, isPrivate: true }, []],
    ['a partial delivery', { ...message, partialDelivery: true }, []],
    ['a missing outbox row', message, [[]]],
    ['a pending send', message, [[{ ...failedRow, status: 'pending' }]]],
    ['an active attempt', message, [[{ ...failedRow, status: 'sending' }]]],
    ['a completed send', message, [[{ ...failedRow, status: 'sent' }]]],
    ['a blocked retry', message, [[{ ...failedRow, retryBlocked: true }]]],
    ['accepted parts', message, [[{ ...failedRow, partsAccepted: 1 }]]],
    [
      'a disconnected channel',
      message,
      [[failedRow], [], [{ ...open, channelStatus: 'disconnected' }]],
    ],
    ['no joined context', message, [[failedRow], [], []]],
    ['an expired window', message, [[failedRow], [], [{ ...open, lastIncomingAt: new Date(0) }]]],
    ['an accepted earlier attempt', message, [[failedRow], [{ id: 'k', status: 'delivered' }]]],
  ])('reports no retry for %s on a replay', async (_name, replayed, reads) => {
    const { db } = createFakeDatabase(reads);
    submitMock.mockResolvedValue({ message: replayed, replayed: true } as never);
    expect((await sendMessage('w', db, input)).retryEligible).toBe(false);
  });

  it('offers a retry for a replayed failed or abandoned send with every gate open', async () => {
    for (const row of [failedRow, { ...failedRow, status: 'abandoned', requestPayload: null }]) {
      const { db } = createFakeDatabase([[row], [], [open]]);
      submitMock.mockResolvedValue({ message, replayed: true } as never);
      expect((await sendMessage('w', db, input)).retryEligible).toBe(true);
    }
  });

  it('offers no retry when no sender runs or the replay window closed during the reads', async () => {
    submitMock.mockResolvedValue({ message, replayed: true } as never);
    const closed = await createOutbound(false).sendMessage('w', createFakeDatabase([]).db, input);
    expect(closed).toMatchObject({ replayed: true, retryEligible: false });
    submitMock.mockResolvedValue({
      message: { ...message, replayExpiresAt: new Date(Date.now() - 1) },
      replayed: true,
    } as never);
    const expired = await sendMessage('w', createFakeDatabase([[failedRow], [], [open]]).db, input);
    expect(expired.retryEligible).toBe(false);
  });

  it('checks templates for the replayed send', async () => {
    const template = { ...message, kind: 'template' };
    const row = {
      ...failedRow,
      requestPayload: templatePayload,
      templateName: 'welcome',
      templateLanguage: 'en',
    };
    submitMock.mockResolvedValue({ message: template, replayed: true } as never);
    const eligible = async (reads: unknown[][]) =>
      (await sendMessage('w', createFakeDatabase(reads).db, input)).retryEligible;
    expect(await eligible([[row], [], [open], components])).toBe(true);
    expect(await eligible([[row], [], [open], []])).toBe(false);
    // Parameters are proven by the resupplied original, so an empty list does not hide the retry.
    expect(await eligible([[row], [], [open], [{ components: [] }]])).toBe(true);
    // The retained identity keeps a retry visible after the payload was cleared.
    expect(await eligible([[{ ...row, requestPayload: null }], [], [open], components])).toBe(true);
    expect(await eligible([[{ ...row, requestPayload: null }], [], [open], []])).toBe(false);
  });

  it('hides the retry of a template that kept no name or language', async () => {
    const template = { ...message, kind: 'template' };
    submitMock.mockResolvedValue({ message: template, replayed: true } as never);
    for (const gone of [{ templateName: null }, { templateLanguage: null }]) {
      const row = {
        ...failedRow,
        requestPayload: null,
        templateName: 'welcome',
        templateLanguage: 'en',
        ...gone,
      };
      const { db } = createFakeDatabase([[row], [], [open]]);
      expect((await sendMessage('w', db, input)).retryEligible).toBe(false);
    }
  });

  it('forwards whether a sender is configured and refuses new provider sends without one', async () => {
    submitMock.mockResolvedValue({ message, replayed: false } as never);
    await createOutbound(false).sendMessage('w', createFakeDatabase([]).db, input);
    expect(submitMock).toHaveBeenLastCalledWith('w', expect.anything(), input, false);
    await createOutbound(true).sendMessage('w', createFakeDatabase([]).db, input);
    expect(submitMock).toHaveBeenLastCalledWith('w', expect.anything(), input, true);
  });
});

describe('retryMessage', () => {
  it.each([
    ['a workspace that is not active', [[{ status: 'deleting' }]], 'workspace_not_found'],
    [
      'a member that is gone, rebound or in another workspace',
      [authorised[0]!, []],
      'workspace_not_found',
    ],
    ['a stored role that is not a known role', [authorised[0]!, [{ role: 'guest' }]], 'forbidden'],
  ])('refuses %s before reading any message', async (_name, reads, error) => {
    const { db, calls } = createFakeDatabase(reads as unknown[][]);
    await expect(retryMessage(WORKSPACE, db, request)).rejects.toThrow(error);
    expect(argsOf(calls, 'set')).toHaveLength(0);
    expect(calls.filter((call) => call.method === 'from')).toHaveLength(reads.length);
  });

  it.each([
    ['no claimed permission', []],
    ['a claim without the reply permission', ['inbox.read' as const]],
  ])(
    'refuses a retry with %s even for a member whose role allows it',
    async (_name, permissions) => {
      const { db } = createFakeDatabase([...authorised]);
      await expect(retryMessage(WORKSPACE, db, { ...request, permissions })).rejects.toThrow(
        'forbidden'
      );
    }
  );

  it('refuses ids that are not UUIDs before touching the database', async () => {
    const { db, calls } = createFakeDatabase([]);
    for (const bad of [{ memberId: 'a' }, { actorUserId: 'user' }]) {
      await expect(retryMessage(WORKSPACE, db, { ...request, ...bad })).rejects.toThrow(
        'forbidden'
      );
    }
    await expect(retryMessage('w', db, request)).rejects.toThrow('forbidden');
    expect(calls).toHaveLength(0);
  });

  it("hashes a resupplied original with the sender's account, so a colleague can still retry it", async () => {
    const colleague = '10000000-0000-4000-8000-0000000000ff';
    const { db } = createFakeDatabase([
      ...withSender(locked(message, failedRow, [open])),
      ...requeued,
    ]);
    expect(
      await retryMessage(WORKSPACE, db, {
        ...request,
        actorUserId: colleague,
        content: { kind: 'text', content: 'Hello' },
      })
    ).toMatchObject({ id: 'm' });
  });

  it.each([
    [
      'a sender member now bound to another account',
      [{ userId: '10000000-0000-4000-8000-0000000000aa' }],
    ],
    ['a sender member that has no account', [{ userId: null }]],
    ['a sender member that no longer exists', []],
  ])('refuses a resupplied original for %s', async (_name, sender) => {
    const { db } = createFakeDatabase(withSender(locked(message, failedRow), sender));
    await expect(
      retryMessage(WORKSPACE, db, { ...request, content: { kind: 'text', content: 'Hello' } })
    ).rejects.toThrow('idempotency_conflict');
  });

  it('reuses the message row for a failed send with its stored payload', async () => {
    const { db, calls } = createFakeDatabase([...locked(message, failedRow, [open]), ...requeued]);
    expect(await retryMessage(WORKSPACE, db, request)).toMatchObject({ id: 'm' });
    const sets = argsOf(calls, 'set');
    expect(sets[0]?.[0]).toMatchObject({
      status: 'pending',
      requestPayload: textPayload,
      providerMessageId: null,
      lockedUntil: null,
    });
    expect(sets[1]?.[0]).toMatchObject({
      deliveryStatus: 'pending',
      providerMessageId: null,
      sendAbandoned: false,
      replayExpiresAt: null,
    });
  });

  it('refuses a retry before any read when no sender is configured', async () => {
    const { db, calls } = createFakeDatabase([]);
    await expect(createOutbound(false).retryMessage(WORKSPACE, db, request)).rejects.toThrow(
      'service_unavailable'
    );
    expect(calls).toHaveLength(0);
  });

  it('refuses a retry when an earlier attempt was already accepted and the message holds another id', async () => {
    const accepted = { id: 'k', status: 'delivered', providerMessageId: 'wamid.1', attempt: 1 };
    const holding = { ...message, providerMessageId: 'wamid.2' };
    const { db, calls } = createFakeDatabase([
      ...locked(holding, failedRow),
      [accepted],
      [holding],
    ]);
    await expect(retryMessage(WORKSPACE, db, request)).rejects.toThrow('retry_not_allowed');
    expect(argsOf(calls, 'set')).toHaveLength(0);
    // The reconciliation is delegated; a live id it does not replace keeps the refusal.
    expect(deliveryMock).toHaveBeenCalledTimes(1);
  });

  it('settles the message with the accepted earlier attempt instead of resending', async () => {
    const accepted = { id: 'k', status: 'delivered', providerMessageId: 'wamid.1', attempt: 1 };
    const settled = { ...message, providerMessageId: 'wamid.1', deliveryStatus: 'delivered' };
    const { db, calls } = createFakeDatabase([
      ...locked({ ...message, providerMessageId: null }, failedRow),
      [accepted],
      [settled],
    ]);
    expect(await retryMessage(WORKSPACE, db, request)).toBe(settled);
    expect(deliveryMock).toHaveBeenCalledWith(
      WORKSPACE,
      expect.anything(),
      'm',
      'delivered',
      'wamid.1',
      undefined,
      1
    );
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('refuses when a newer attempt keeps the message from adopting the earlier one', async () => {
    const accepted = { id: 'k', status: 'sent', providerMessageId: 'wamid.1', attempt: 1 };
    const { db } = createFakeDatabase([
      ...locked({ ...message, providerMessageId: null }, failedRow),
      [accepted],
      [{ ...message, providerMessageId: null }],
    ]);
    await expect(retryMessage(WORKSPACE, db, request)).rejects.toThrow('retry_not_allowed');
  });

  it('hides messages outside the workspace, conversation or seller direction', async () => {
    const { db } = createFakeDatabase([...authorised, []]);
    await expect(retryMessage(WORKSPACE, db, request)).rejects.toThrow('message_not_found');
    // An unknown workspace is refused before any message is looked up.
    await expect(retryMessage(WORKSPACE, createFakeDatabase([[]]).db, request)).rejects.toThrow(
      'workspace_not_found'
    );
  });

  it.each([
    ['no outbox row', message, undefined],
    ['no message', undefined, failedRow],
    ['a pending send', message, { ...failedRow, status: 'pending' }],
    ['an active attempt', message, { ...failedRow, status: 'sending' }],
    ['a completed send', message, { ...failedRow, status: 'sent' }],
    ['a blocked send', message, { ...failedRow, retryBlocked: true }],
    ['accepted parts', message, { ...failedRow, partsAccepted: 2 }],
    ['partial delivery', { ...message, partialDelivery: true }, failedRow],
    ['a cleaned-up key', { ...message, requestHash: null }, failedRow],
    ['an expired replay window', { ...message, replayExpiresAt: new Date(0) }, failedRow],
  ])('refuses %s', async (_name, msg, row) => {
    const { db, calls } = createFakeDatabase(locked(msg as object, row));
    await expect(retryMessage(WORKSPACE, db, request)).rejects.toThrow('retry_not_allowed');
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('accepts a replay window that has not expired yet', async () => {
    const future = new Date(Date.now() + 60_000);
    const { db } = createFakeDatabase([
      ...locked({ ...message, replayExpiresAt: future }, failedRow, [open]),
      ...requeued,
    ]);
    await retryMessage(WORKSPACE, db, request);
  });

  it('requires the original request when the stored payload is gone', async () => {
    const gone = { ...failedRow, requestPayload: null };
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase(locked(message, gone)).db, request)
    ).rejects.toMatchObject({ message: 'validation_failed', fields: { content: 'required' } });
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase(withSender(locked(message, gone))).db, {
        ...request,
        content: { kind: 'text', content: 'Other' },
      })
    ).rejects.toThrow('idempotency_conflict');
    const { db, calls } = createFakeDatabase([
      ...withSender(locked(message, gone, [open])),
      ...requeued,
    ]);
    await retryMessage(WORKSPACE, db, { ...request, content: { kind: 'text', content: 'Hello' } });
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ requestPayload: textPayload });
  });

  it('checks supplied content against the hash even when a payload is stored', async () => {
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase(withSender(locked(message, failedRow))).db, {
        ...request,
        content: { kind: 'text', content: 'Tampered' },
      })
    ).rejects.toThrow('idempotency_conflict');
  });

  it('hashes with the outbox member when the sender was erased', async () => {
    const orphan = { ...message, senderMemberId: null };
    const { db } = createFakeDatabase([
      ...withSender(locked(orphan, { ...failedRow, requestPayload: null, memberId: 'a' }, [open])),
      ...requeued,
    ]);
    await retryMessage(WORKSPACE, db, { ...request, content: { kind: 'text', content: 'Hello' } });
  });

  it('requires the duplicate acknowledgement for an unresolved send', async () => {
    const abandoned = { ...failedRow, status: 'abandoned', requestPayload: null };
    const content = { kind: 'text', content: 'Hello' } as const;
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase(locked(message, abandoned)).db, request)
    ).rejects.toMatchObject({ fields: { content: 'required' } });
    await expect(
      retryMessage(
        WORKSPACE,
        createFakeDatabase([...withSender(locked(message, abandoned)), []]).db,
        {
          ...request,
          content,
        }
      )
    ).rejects.toMatchObject({ fields: { acknowledgeDuplicate: 'required' } });
    const flagged = { ...message, sendAbandoned: true };
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase([...locked(flagged, failedRow), []]).db, request)
    ).rejects.toMatchObject({ fields: { acknowledgeDuplicate: 'required' } });
    const { db } = createFakeDatabase([
      ...withSender(locked(message, abandoned, [open])),
      ...requeued,
    ]);
    await retryMessage(WORKSPACE, db, { ...request, content, acknowledgeDuplicate: true });
  });

  it.each([
    [
      'a disconnected channel',
      { ...open, channelStatus: 'reauthorization_required' },
      'channel_disconnected',
    ],
    ['an Instagram channel', { ...open, channelType: 'instagram' }, 'window_expired'],
    ['an expired window', { ...open, lastIncomingAt: new Date(0) }, 'window_expired'],
    ['a held identity', { ...open, hold: true }, 'validation_failed'],
    ['a phone mismatch', { ...open, phone: '+1' }, 'validation_failed'],
    ['a missing phone', { ...open, phone: null }, 'validation_failed'],
  ])('rechecks the gates for %s', async (_name, context, code) => {
    const { db, calls } = createFakeDatabase(locked(message, failedRow, [context]));
    const error = await retryMessage(WORKSPACE, db, request).catch((caught: Error) => caught);
    expect(error).toMatchObject({ message: code });
    if (code === 'validation_failed')
      expect(error).toMatchObject({ fields: { recipient: 'blocked' } });
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('rechecks template approval and parameters and accepts resupplied template content', async () => {
    const template = {
      ...message,
      kind: 'template',
      requestHash: hashOf(
        'template',
        canonicalPayload({
          kind: 'template',
          content: '',
          name: 'welcome',
          language: 'en',
          params: ['Asha'],
        })
      ),
    };
    const row = {
      ...failedRow,
      requestPayload: templatePayload,
      templateName: 'welcome',
      templateLanguage: 'en',
    };
    await expect(
      retryMessage(WORKSPACE, createFakeDatabase(locked(template, row, [open], [])).db, request)
    ).rejects.toThrow('template_not_approved');
    await expect(
      retryMessage(
        WORKSPACE,
        createFakeDatabase(locked(template, row, [open], [{ components: [] }])).db,
        request
      )
    ).rejects.toThrow('template_params_invalid');
    const { db } = createFakeDatabase([
      ...withSender(locked(template, { ...row, requestPayload: null }, [open], components)),
      ...requeued,
    ]);
    await retryMessage(WORKSPACE, db, {
      ...request,
      content: { kind: 'template', name: 'welcome', language: 'en', params: ['Asha'] },
    });
    const bare = createFakeDatabase(
      withSender(locked(template, { ...row, requestPayload: null }, [open], []))
    );
    await expect(
      retryMessage(WORKSPACE, bare.db, {
        ...request,
        content: { kind: 'template', name: 'welcome', language: 'en', params: ['Asha'] },
      })
    ).rejects.toThrow('template_not_approved');
    // A payload that disagrees with the retained identity is not the original request.
    const drifted = createFakeDatabase(
      locked(template, { ...row, requestPayload: {} }, [open], [])
    );
    await expect(retryMessage(WORKSPACE, drifted.db, request)).rejects.toThrow(
      'idempotency_conflict'
    );
    // Without retained name and language a template fails closed, even with the original resupplied.
    const unknown = { ...row, requestPayload: null, templateName: null, templateLanguage: null };
    await expect(
      retryMessage(
        WORKSPACE,
        createFakeDatabase(withSender(locked(template, unknown, [open], components))).db,
        {
          ...request,
          content: { kind: 'template', name: 'welcome', language: 'en', params: ['Asha'] },
        }
      )
    ).rejects.toThrow('template_not_approved');
  });
});
