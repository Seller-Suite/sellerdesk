import { canonicalHash, canonicalPayload } from '../../../src/modules/inbox/canonical';
import { submit } from '../../../src/modules/inbox/messages';
import { retryMessage, sendMessage } from '../../../src/modules/inbox/outbound';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

jest.mock('../../../src/modules/inbox/messages');
const submitMock = jest.mocked(submit);

const hashOf = (kind: 'text' | 'template', payload: object) =>
  canonicalHash('t', 'a', kind, false, payload);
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
const request = { conversationId: 't', messageId: 'm', memberId: 'a', acknowledgeDuplicate: false };
// Queue member, target, channel lock, message and outbox reads of the retry transaction.
const locked = (msg: object, row: object | undefined, ...rest: unknown[][]) => [
  [{ id: 'a' }],
  [{ channelId: 'c' }],
  [{ id: 'c' }],
  [msg],
  row ? [row] : [],
  ...rest,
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
      [[failedRow], [{ ...open, channelStatus: 'disconnected' }]],
    ],
    ['no joined context', message, [[failedRow], []]],
    ['an expired window', message, [[failedRow], [{ ...open, lastIncomingAt: new Date(0) }]]],
  ])('reports no retry for %s on a replay', async (_name, replayed, reads) => {
    const { db } = createFakeDatabase(reads);
    submitMock.mockResolvedValue({ message: replayed, replayed: true } as never);
    expect((await sendMessage('w', db, input)).retryEligible).toBe(false);
  });

  it('offers a retry for a replayed failed or abandoned send with every gate open', async () => {
    for (const row of [failedRow, { ...failedRow, status: 'abandoned', requestPayload: null }]) {
      const { db } = createFakeDatabase([[row], [open]]);
      submitMock.mockResolvedValue({ message, replayed: true } as never);
      expect((await sendMessage('w', db, input)).retryEligible).toBe(true);
    }
  });

  it('checks templates for the replayed send', async () => {
    const template = { ...message, kind: 'template' };
    const row = { ...failedRow, requestPayload: templatePayload };
    submitMock.mockResolvedValue({ message: template, replayed: true } as never);
    expect(
      (await sendMessage('w', createFakeDatabase([[row], [open], components]).db, input))
        .retryEligible
    ).toBe(true);
    expect(
      (await sendMessage('w', createFakeDatabase([[row], [open], []]).db, input)).retryEligible
    ).toBe(false);
    expect(
      (await sendMessage('w', createFakeDatabase([[row], [open], [{ components: [] }]]).db, input))
        .retryEligible
    ).toBe(false);
    expect(
      (
        await sendMessage(
          'w',
          createFakeDatabase([[{ ...row, requestPayload: null }], [open], []]).db,
          input
        )
      ).retryEligible
    ).toBe(false);
  });
});

describe('retryMessage', () => {
  it('reuses the message row for a failed send with its stored payload', async () => {
    const { db, calls } = createFakeDatabase([...locked(message, failedRow, [open]), ...requeued]);
    expect(await retryMessage('w', db, request)).toMatchObject({ id: 'm' });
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

  it('hides messages outside the workspace, conversation or seller direction', async () => {
    const { db } = createFakeDatabase([[{ id: 'a' }], []]);
    await expect(retryMessage('w', db, request)).rejects.toThrow('message_not_found');
    await expect(retryMessage('w', createFakeDatabase([[]]).db, request)).rejects.toThrow(
      'not_found'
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
    await expect(retryMessage('w', db, request)).rejects.toThrow('retry_not_allowed');
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });

  it('accepts a replay window that has not expired yet', async () => {
    const future = new Date(Date.now() + 60_000);
    const { db } = createFakeDatabase([
      ...locked({ ...message, replayExpiresAt: future }, failedRow, [open]),
      ...requeued,
    ]);
    await retryMessage('w', db, request);
  });

  it('requires the original request when the stored payload is gone', async () => {
    const gone = { ...failedRow, requestPayload: null };
    await expect(
      retryMessage('w', createFakeDatabase(locked(message, gone)).db, request)
    ).rejects.toMatchObject({ message: 'validation_failed', fields: { content: 'required' } });
    await expect(
      retryMessage('w', createFakeDatabase(locked(message, gone)).db, {
        ...request,
        content: { kind: 'text', content: 'Other' },
      })
    ).rejects.toThrow('idempotency_conflict');
    const { db, calls } = createFakeDatabase([...locked(message, gone, [open]), ...requeued]);
    await retryMessage('w', db, { ...request, content: { kind: 'text', content: 'Hello' } });
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ requestPayload: textPayload });
  });

  it('checks supplied content against the hash even when a payload is stored', async () => {
    await expect(
      retryMessage('w', createFakeDatabase(locked(message, failedRow)).db, {
        ...request,
        content: { kind: 'text', content: 'Tampered' },
      })
    ).rejects.toThrow('idempotency_conflict');
  });

  it('hashes with the outbox member when the sender was erased', async () => {
    const orphan = { ...message, senderMemberId: null };
    const { db } = createFakeDatabase([
      ...locked(orphan, { ...failedRow, requestPayload: null, memberId: 'a' }, [open]),
      ...requeued,
    ]);
    await retryMessage('w', db, { ...request, content: { kind: 'text', content: 'Hello' } });
  });

  it('requires the duplicate acknowledgement for an unresolved send', async () => {
    const abandoned = { ...failedRow, status: 'abandoned', requestPayload: null };
    const content = { kind: 'text', content: 'Hello' } as const;
    await expect(
      retryMessage('w', createFakeDatabase(locked(message, abandoned)).db, request)
    ).rejects.toMatchObject({ fields: { content: 'required' } });
    await expect(
      retryMessage('w', createFakeDatabase(locked(message, abandoned)).db, { ...request, content })
    ).rejects.toMatchObject({ fields: { acknowledgeDuplicate: 'required' } });
    const flagged = { ...message, sendAbandoned: true };
    await expect(
      retryMessage('w', createFakeDatabase(locked(flagged, failedRow)).db, request)
    ).rejects.toMatchObject({ fields: { acknowledgeDuplicate: 'required' } });
    const { db } = createFakeDatabase([...locked(message, abandoned, [open]), ...requeued]);
    await retryMessage('w', db, { ...request, content, acknowledgeDuplicate: true });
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
    const error = await retryMessage('w', db, request).catch((caught: Error) => caught);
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
    const row = { ...failedRow, requestPayload: templatePayload };
    await expect(
      retryMessage('w', createFakeDatabase(locked(template, row, [open], [])).db, request)
    ).rejects.toThrow('template_not_approved');
    await expect(
      retryMessage(
        'w',
        createFakeDatabase(locked(template, row, [open], [{ components: [] }])).db,
        request
      )
    ).rejects.toThrow('template_params_invalid');
    const { db } = createFakeDatabase([
      ...locked(template, { ...row, requestPayload: null }, [open], components),
      ...requeued,
    ]);
    await retryMessage('w', db, {
      ...request,
      content: { kind: 'template', name: 'welcome', language: 'en', params: ['Asha'] },
    });
    const bare = createFakeDatabase([
      ...locked(template, { ...row, requestPayload: null }, [open], []),
    ]);
    await expect(
      retryMessage('w', bare.db, {
        ...request,
        content: { kind: 'template', name: 'welcome', language: 'en', params: ['Asha'] },
      })
    ).rejects.toThrow('template_not_approved');
    const noName = createFakeDatabase(locked(template, { ...row, requestPayload: {} }, [open], []));
    await expect(retryMessage('w', noName.db, request)).rejects.toThrow('template_not_approved');
  });
});
