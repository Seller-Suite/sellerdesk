import type { Permission } from '@repo/contracts';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';
import { canonicalHash } from '../../../src/modules/inbox/canonical';
import { command } from '../../../src/modules/inbox/commands';
import {
  delivery,
  receive,
  receiveReceipt,
  send,
  submit,
} from '../../../src/modules/inbox/messages';
import { countsForMember, detail, list, timeline } from '../../../src/modules/inbox/queries';
import { disconnect } from '../../../src/modules/inbox/repository';
import type { Receipt } from '../../../src/modules/inbox/types';

const WORKSPACE = '20000000-0000-4000-8000-000000000001';
const MEMBER = '20000000-0000-4000-8000-000000000002';
const USER = '20000000-0000-4000-8000-000000000003';
const now = new Date();
const actor = { joinedAt: new Date(0) };
// The two locks a write takes before anything else: the active workspace, then the member and its stored role.
const authorised = [[{ status: 'active' }], [{ role: 'agent' }]];
const REPLY: Permission[] = ['inbox.reply'];
const READER = { memberId: MEMBER, actorUserId: USER, permissions: ['inbox.read'] as Permission[] };
// The reader's snapshot checks, in order: the active workspace, then the member with its role and join time.
const readerChecks = [[{ status: 'active' }], [{ role: 'agent', joinedAt: new Date(0) }]];
const channel = { type: 'whatsapp', status: 'connected', connectedAt: now, isCoexistence: true };
const thread = {
  id: 't',
  channelId: 'c',
  lastIncomingSeq: 2n,
  lastIncomingAt: now,
  lastHumanReplySeq: 0n,
  needsActionClearedThroughSeq: 0n,
  needsActionManual: false,
  status: 'open',
  sortAt: now,
  version: 1,
};
const contact = { id: 'person', identityRef: '919999999999', phoneE164: '+919999999999' };
const input: Receipt = {
  channelId: 'c',
  providerMessageId: 'mid',
  origin: 'customer',
  kind: 'text',
  content: 'hello',
  identityRef: contact.identityRef,
};
const receipt = {
  source: 'whatsapp',
  providerEventRef: 'mid',
  status: 'processing',
  eventType: 'inbound_message',
  receivedAt: now,
};
const message = { ...input, id: 'm', seq: 3n, providerCreatedAt: now };
const request = {
  conversationId: 't',
  memberId: MEMBER,
  actorUserId: USER,
  permissions: REPLY,
  clientMessageId: 'key',
  kind: 'text',
  content: 'reply',
  isPrivate: false,
} as const;
const seller = {
  ...request,
  origin: 'seller',
  id: 's',
  providerCreatedAt: now,
  seq: 4n,
  deliveryStatus: 'pending',
  version: 1,
};

describe('Inbox receipt ownership', () => {
  it('only completes a matching claim and removes its payload after the last part', async () => {
    const { db, calls } = createFakeDatabase([
      [channel],
      [receipt],
      [channel],
      [],
      [],
      [],
      [contact],
      [thread],
      [{ ...thread, status: 'snoozed' }],
      [{ seq: '3' }],
      [message],
      [{ phone: contact.phoneE164 }],
      [],
      [channel],
      [{ id: 'duplicate' }],
      [],
    ]);
    const result = await receiveReceipt('w', db, 'event', [input, input]);
    expect(result.map((r) => r.status)).toEqual(['inserted', 'duplicate']);
    expect(argsOf(calls, 'set')).toMatchObject([
      [{ status: 'open', needsAction: true, lastMessagePreview: 'hello' }],
      [{ status: 'done', payloadRedacted: null, lockedUntil: null }],
    ]);
  });
  it.each([
    { status: 'done' },
    { providerEventRef: 'another' },
    { source: 'instagram' },
    { eventType: 'echo_message' },
  ])('rejects a mismatched claim %j', async (patch) => {
    const { db, calls } = createFakeDatabase([[channel], [{ ...receipt, ...patch }]]);
    await expect(receiveReceipt('w', db, 'event', [input])).rejects.toThrow('invalid_receipt');
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });
  it('does not complete a claim on ambiguous identity', async () => {
    const { db, calls } = createFakeDatabase([
      [channel],
      [receipt],
      [channel],
      [],
      [contact],
      [{ id: 'other' }],
    ]);
    expect(await receiveReceipt('w', db, 'event', [input])).toEqual([{ status: 'held' }]);
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });
  it('rejects empty and misordered batches', async () => {
    for (const parts of [[], [{ ...input, providerPartIndex: 1 }]]) {
      await expect(
        receiveReceipt('w', createFakeDatabase([[channel], [receipt]]).db, 'event', parts)
      ).rejects.toThrow('invalid_receipt');
    }
  });
  it('holds changed phone references without adding aliases', async () => {
    const { db, calls } = createFakeDatabase([[channel], [], [], [contact], [contact]]);
    expect(
      await receive('w', db, {
        ...input,
        identityRef: '123456789',
        aliases: [{ aliasKind: 'bsuid', aliasRef: 'alias' }],
      })
    ).toEqual({ status: 'held' });
    expect(argsOf(calls, 'set')).toEqual([[{ identityReviewPending: true }]]);
  });
  it('treats an echo of an earlier send attempt as a duplicate of that message', async () => {
    const { db, calls } = createFakeDatabase([[channel], [], [{ id: 'sent-message' }]]);
    expect(await receive('w', db, { ...input, origin: 'native_echo' })).toMatchObject({
      status: 'duplicate',
    });
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });
  it('applies alias-only echoes without changing the customer window', async () => {
    const echo = {
      ...message,
      origin: 'native_echo',
      providerCreatedAt: new Date(now.getTime() + 1),
    };
    const { db, calls } = createFakeDatabase([
      [channel],
      [],
      [],
      [],
      [contact],
      [contact],
      [],
      [],
      [thread],
      [{ ...thread }],
      [{ seq: '3' }],
      [echo],
      [],
      [],
    ]);
    await receive('w', db, {
      ...input,
      origin: 'native_echo',
      identityRef: undefined,
      aliases: [
        { aliasKind: 'parent_bsuid', aliasRef: 'b' },
        { aliasKind: 'bsuid', aliasRef: 'a' },
      ],
    });
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({
      lastHumanReplySeq: 3n,
      lastIncomingAt: now,
      needsAction: false,
    });
  });
  it.each([
    [[], 'not_found'],
    [[{ ...channel, status: 'disconnected' }], 'channel_disconnected'],
    [[{ ...channel, isCoexistence: false }], 'unexpected_echo'],
  ] as const)('checks the channel %j', async (rows, error) => {
    await expect(
      receive('w', createFakeDatabase([rows]).db, { ...input, origin: 'native_echo' })
    ).rejects.toThrow(error);
  });
  it('holds missing senders and orphaned aliases', async () => {
    for (const alias of [undefined, 'orphan']) {
      const { db } = createFakeDatabase([[{ ...channel, type: 'instagram' }], [], [], []]);
      expect(
        await receive('w', db, {
          ...input,
          identityRef: undefined,
          aliases: alias ? [{ aliasKind: 'bsuid', aliasRef: alias }] : [],
        })
      ).toEqual({ status: 'held' });
    }
  });
});

const sending = { status: 'sending', attempts: 1 };

describe('Provider sends', () => {
  const template = {
    ...request,
    kind: 'template',
    name: 'welcome',
    language: 'en',
    content: '',
  } as const;
  const prefix = [...authorised, [thread], [channel], [], [], [thread]];
  it('queues canonical parameters and projects a named preview', async () => {
    const { db, calls } = createFakeDatabase([
      ...prefix,
      [contact],
      [{ components: [{ type: 'BODY', text: '{{1}}' }] }],
      [{ seq: '4' }],
      [{ ...seller, ...template }],
      [],
      [],
      [],
    ]);
    await send(WORKSPACE, db, { ...template, params: ['Alex'] });
    expect(argsOf(calls, 'values')[1]?.[0]).toMatchObject({
      requestPayload: { name: 'welcome', params: ['Alex'] },
    });
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ lastMessagePreview: 'Template: welcome' });
  });
  it('rejects invalid templates, recipients, windows and stale channels before writing', async () => {
    const cases: [unknown[], typeof request | typeof template, string][] = [
      [[[]], request, 'workspace_not_found'],
      [[[{ status: 'deleting' }]], request, 'workspace_not_found'],
      [[authorised[0]!, []], request, 'workspace_not_found'],
      [[...authorised, []], request, 'not_found'],
      [[...prefix, [contact], []], template, 'template_not_approved'],
      [[...prefix, [contact], [{ components: [] }]], template, 'template_params_invalid'],
      [
        [...prefix, [contact], [{ components: [{ type: 'BODY', text: '{{1}}' }] }]],
        template,
        'template_params_invalid',
      ],
      [[...prefix, [{ ...contact, identityReviewPending: true }]], request, 'validation_failed'],
      [[...prefix.slice(0, 6), [{ ...thread, lastIncomingAt: null }]], request, 'window_expired'],
      [
        [...authorised, [thread], [{ ...channel, status: 'connecting' }], [], [], [thread]],
        request,
        'channel_disconnected',
      ],
      [[...prefix.slice(0, 5), [seller]], request, 'idempotency_conflict'],
    ];
    for (const [results, body, error] of cases) {
      const { db, calls } = createFakeDatabase(results);
      await expect(send(WORKSPACE, db, body)).rejects.toThrow(error);
      expect(argsOf(calls, 'insert')).toHaveLength(0);
    }
  });
  it('reports a replay of the same request without creating anything', async () => {
    const requestHash = canonicalHash('t', MEMBER, USER, 'text', false, { content: 'reply' });
    const { db, calls } = createFakeDatabase([...prefix.slice(0, 5), [{ ...seller, requestHash }]]);
    expect(await submit(WORKSPACE, db, request)).toEqual({
      message: { ...seller, requestHash },
      replayed: true,
    });
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });
  it('keeps provider sends off Instagram until its slice ships', async () => {
    const instagram = [
      ...authorised,
      [thread],
      [{ ...channel, type: 'instagram' }],
      [],
      [],
      [thread],
    ];
    const { db, calls } = createFakeDatabase(instagram);
    await expect(send(WORKSPACE, db, request)).rejects.toThrow('window_expired');
    expect(argsOf(calls, 'insert')).toHaveLength(0);
  });
  it('reclaims expired keys for private notes without an outbox or public projection', async () => {
    const { db, calls } = createFakeDatabase([
      ...prefix.slice(0, 5),
      [{ ...seller, replayExpiresAt: new Date(0) }],
      [],
      [],
      [thread],
      [{ seq: '5' }],
      [{ ...seller, isPrivate: true }],
    ]);
    await send(WORKSPACE, db, { ...request, isPrivate: true });
    expect(argsOf(calls, 'insert')).toHaveLength(1);
    expect(argsOf(calls, 'set')).toEqual([
      [{ clientMessageId: null, requestHash: null, replayExpiresAt: null }],
    ]);
  });
  it('merges an echo and updates the reply cursor on acceptance', async () => {
    const { db, calls } = createFakeDatabase([
      [thread],
      [channel],
      [seller],
      [sending],
      [],
      [],
      [{ seq: 5n }],
      [],
      [{ message: seller }],
      [],
      [{ ...thread, status: 'resolved', lastHumanReplySeq: 5n }],
      [],
      [],
      [],
    ]);
    await delivery('w', db, 's', 'sent', 'mid');
    expect(argsOf(calls, 'set')).toMatchObject([
      [{ deliveryStatus: 'sent' }],
      [{ status: 'sent', requestPayload: null }],
      [{ lastHumanReplySeq: 4n, status: 'open' }],
    ]);
  });
  it('retains retry data on a refusal and ignores repeated receipts', async () => {
    const owner = { ...seller, providerMessageId: 'mid' };
    const { db, calls } = createFakeDatabase([
      [thread],
      [channel],
      [owner],
      [sending],
      [],
      [],
      [],
      [],
      [],
      [thread],
      [channel],
      [{ ...owner, deliveryStatus: 'failed' }],
      [sending],
      [],
    ]);
    await delivery('w', db, 's', 'failed', 'mid');
    await delivery('w', db, 's', 'failed', 'mid');
    expect(argsOf(calls, 'set')).toHaveLength(2);
    expect(argsOf(calls, 'set')[1]?.[0]).not.toHaveProperty('requestPayload');
  });
  it('resolves an abandoned send when a provider status confirms it', async () => {
    const { db, calls } = createFakeDatabase([
      [thread],
      [channel],
      [{ ...seller, sendAbandoned: true }],
      [{ status: 'abandoned', attempts: 1 }],
      [],
      [],
      [],
      [],
      [],
      [thread],
    ]);
    await delivery('w', db, 's', 'sent', 'mid');
    expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({
      deliveryStatus: 'sent',
      sendAbandoned: false,
    });
  });
  it('records another provider id without replacing the one the message holds', async () => {
    const { db, calls } = createFakeDatabase([
      [thread],
      [channel],
      [{ ...seller, providerMessageId: 'x' }],
      [sending],
      [],
      [],
      [],
    ]);
    await delivery('w', db, 's', 'sent', 'mid');
    expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({ providerMessageId: 'mid' });
    expect(argsOf(calls, 'set')).toHaveLength(0);
  });
  it('rejects a provider id that belongs to another message', async () => {
    const { db } = createFakeDatabase([
      [thread],
      [channel],
      [seller],
      [sending],
      [{ id: 'k', messageId: 'other', attempt: 1, status: 'sent' }],
    ]);
    await expect(delivery('w', db, 's', 'delivered', 'mid')).rejects.toThrow('provider_mismatch');
  });
  describe('receipts for an earlier attempt', () => {
    const cleared = { ...seller, providerMessageId: null, deliveryStatus: 'failed', version: 1 };
    const earlier = { id: 'k', messageId: 's', attempt: 1, status: 'sent' };
    it('settles a queued retry with the earlier accepted id and cancels it', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [cleared],
        [{ status: 'pending', attempts: 1 }],
        [earlier],
        [],
        [],
        [],
        [],
        [thread],
        [],
      ]);
      await delivery('w', db, 's', 'delivered', 'mid');
      expect(argsOf(calls, 'set')).toMatchObject([
        [{ status: 'delivered' }],
        [{ deliveryStatus: 'delivered', providerMessageId: 'mid', sendAbandoned: false }],
        [{ status: 'sent', providerMessageId: 'mid', requestPayload: null }],
        [{ version: expect.anything() }],
      ]);
    });
    it('records only the earlier attempt while a newer one is in flight', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending' }],
        [{ status: 'sending', attempts: 2 }],
        [earlier],
        [],
        [],
      ]);
      await delivery('w', db, 's', 'delivered', 'mid');
      expect(argsOf(calls, 'set')).toEqual([
        [{ status: 'delivered', updatedAt: expect.any(Date) }],
      ]);
    });
    it('records an earlier acceptance without clearing the warning of an abandoned newer attempt', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending', sendAbandoned: true }],
        [{ status: 'abandoned', attempts: 2 }],
        [earlier],
        [],
        [],
      ]);
      await delivery('w', db, 's', 'delivered', 'mid');
      expect(argsOf(calls, 'set')).toEqual([
        [{ status: 'delivered', updatedAt: expect.any(Date) }],
      ]);
    });
    it('lets an acceptance correct a failure that belonged to another attempt', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [cleared],
        [{ status: 'failed', attempts: 2 }],
        [earlier],
        [],
        [],
        [],
        [thread],
        [],
      ]);
      await delivery('w', db, 's', 'sent', 'mid', undefined, 1);
      expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({ deliveryStatus: 'sent' });
    });
    it('does not revive an attempt the provider failed with a repeated acceptance', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [cleared],
        [{ status: 'pending', attempts: 1 }],
        [{ ...earlier, status: 'failed' }],
        [],
      ]);
      await delivery('w', db, 's', 'sent', 'mid');
      expect(argsOf(calls, 'set')).toHaveLength(0);
    });
    it('never lets an earlier failure or a repeated status touch the message', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending' }],
        [{ status: 'pending', attempts: 1 }],
        [earlier],
        [],
      ]);
      await delivery('w', db, 's', 'failed', 'mid');
      expect(argsOf(calls, 'set')).toEqual([[{ status: 'failed', updatedAt: expect.any(Date) }]]);
      const repeat = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, providerMessageId: 'mid', deliveryStatus: 'sent' }],
        [{ status: 'pending', attempts: 1 }],
        [earlier],
        [],
      ]);
      await delivery('w', repeat.db, 's', 'sent', 'mid');
      expect(argsOf(repeat.calls, 'set')).toHaveLength(0);
    });
    it('removes an echo of the earlier attempt and repairs the projection without touching the message', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending' }],
        [{ status: 'sending', attempts: 2 }],
        [],
        [],
        [{ seq: 9n }],
        [{ message: { ...seller, seq: 4n }, name: null }],
        [{ ...thread, lastHumanReplySeq: 9n }],
        [],
        [],
        [],
      ]);
      await delivery('w', db, 's', 'sent', 'mid', undefined, 1);
      expect(argsOf(calls, 'delete')).toHaveLength(1);
      const sets = argsOf(calls, 'set').map((call) => call[0]);
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ lastHumanReplySeq: expect.anything() });
      expect(sets[0]).not.toHaveProperty('deliveryStatus');
    });
    it('keeps a slow earlier worker from settling over a newer claimed attempt', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending' }],
        [{ status: 'sending', attempts: 2 }],
        [],
        [],
        [],
      ]);
      await delivery('w', db, 's', 'sent', 'mid', undefined, 1);
      expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({
        attempt: 1,
        providerMessageId: 'mid',
      });
      expect(argsOf(calls, 'set')).toHaveLength(0);
    });
    it('settles a slow earlier worker when the retry is only queued', async () => {
      const { db, calls } = createFakeDatabase([
        [thread],
        [channel],
        [{ ...cleared, deliveryStatus: 'pending' }],
        [{ status: 'pending', attempts: 1 }],
        [],
        [],
        [],
        [],
        [],
        [thread],
        [],
      ]);
      await delivery('w', db, 's', 'sent', 'mid', undefined, 1);
      expect(argsOf(calls, 'set')[1]?.[0]).toMatchObject({ status: 'sent', requestPayload: null });
    });
  });
  it('disconnects without releasing the channel identity', async () => {
    const { db, calls } = createFakeDatabase([[channel], [], []]);
    await disconnect('w', db, 'c');
    expect(argsOf(calls, 'delete')).toHaveLength(1);
    expect(argsOf(calls, 'set')).toMatchObject([[{ status: 'disconnected' }]]);
  });
});

describe('Inbox navigation', () => {
  it.each(['resolve', 'reopen', 'flag', 'unflag', 'arrival', 'read', 'unread'] as const)(
    'persists %s under the conversation lock',
    async (action) => {
      const bound = action === 'read' || action === 'arrival';
      const { db, calls } = createFakeDatabase([
        ...(bound ? authorised : []),
        [actor],
        [{ ...thread }],
        [channel],
        [{ seq: '2' }],
        [{ seq: '1' }],
        [],
      ]);
      await command(
        WORKSPACE,
        db,
        MEMBER,
        't',
        action,
        undefined,
        bound ? { actorUserId: USER, permissions: REPLY } : undefined
      );
      if (['arrival', 'read', 'unread'].includes(action))
        expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({
          forcedUnread: action === 'unread',
          lastReadSeq: action === 'unread' ? 1n : 2n,
        });
      else
        expect(argsOf(calls, 'set')[0]?.[0]).toMatchObject({
          status: action === 'resolve' ? 'resolved' : 'open',
          needsActionManual: action === 'flag',
        });
    }
  );
  it('checks read targets and resolved flags', async () => {
    for (const found of [true, false]) {
      const { db, calls } = createFakeDatabase([
        ...authorised,
        [actor],
        [thread],
        found ? [message] : [],
        [],
      ]);
      const result = command(WORKSPACE, db, MEMBER, 't', 'read', 'm', {
        actorUserId: USER,
        permissions: REPLY,
      });
      if (!found) await expect(result).rejects.toThrow('message_not_found');
      else {
        await result;
        expect(argsOf(calls, 'values')[0]?.[0]).toMatchObject({ lastReadSeq: 3n });
      }
    }
    await expect(
      command(
        'w',
        createFakeDatabase([[actor], [{ ...thread, status: 'resolved' }]]).db,
        'a',
        't',
        'flag'
      )
    ).rejects.toThrow('validation_failed');
  });
  it('pages filtered conversations with the last visible sort key', async () => {
    const id = '81b82e4b-2ff0-487d-94bf-40c9a4383f09';
    const row = { conversation: { ...thread, id } };
    const { db } = createFakeDatabase([
      ...readerChecks,
      [{ all: 2 }],
      [row, row],
      ...readerChecks,
      [{ all: 2 }],
      [row],
    ]);
    const first = await list(WORKSPACE, db, READER, { limit: 1 });
    expect(first.items).toEqual([row]);
    expect(first.cursor).toBeTruthy();
    const next = await list(WORKSPACE, db, READER, {
      cursor: first.cursor,
      channelId: id,
      q: 'Alex',
      from: now,
      to: now,
    });
    expect(next.cursor).toBeNull();
  });
  it('merges events and messages into a bounded timeline', async () => {
    const { db } = createFakeDatabase([
      ...readerChecks,
      [thread],
      [{ message }],
      [{ seq: 4n }, { seq: 1n }],
      ...readerChecks,
      [thread],
      [],
      [],
    ]);
    const page = await timeline(WORKSPACE, db, READER, 't', undefined, 2);
    expect(page.items.map((i) => i.seq)).toEqual([4n, 3n]);
    expect(page.cursor).toBe('3');
    expect((await timeline(WORKSPACE, db, READER, 't', 3n)).cursor).toBeNull();
    await expect(
      timeline(WORKSPACE, createFakeDatabase([...readerChecks, []]).db, READER, 't')
    ).rejects.toThrow('not_found');
  });
  it('refuses every read before reading a row when the claim lacks inbox.read or the actor is gone', async () => {
    const claimless = { ...READER, permissions: REPLY };
    for (const read of [
      (db: Parameters<typeof list>[1], reader: typeof READER) => list(WORKSPACE, db, reader),
      (db: Parameters<typeof list>[1], reader: typeof READER) => detail(WORKSPACE, db, reader, 't'),
      (db: Parameters<typeof list>[1], reader: typeof READER) =>
        countsForMember(WORKSPACE, db, reader),
      (db: Parameters<typeof list>[1], reader: typeof READER) =>
        timeline(WORKSPACE, db, reader, 't'),
    ]) {
      await expect(read(createFakeDatabase([...readerChecks]).db, claimless)).rejects.toThrow(
        'forbidden'
      );
      await expect(
        read(createFakeDatabase([[{ status: 'active' }], []]).db, READER)
      ).rejects.toThrow('workspace_not_found');
      await expect(read(createFakeDatabase([[]]).db, READER)).rejects.toThrow(
        'workspace_not_found'
      );
      await expect(
        read(createFakeDatabase([...readerChecks]).db, { ...READER, actorUserId: 'user' })
      ).rejects.toThrow('forbidden');
    }
  });
});
