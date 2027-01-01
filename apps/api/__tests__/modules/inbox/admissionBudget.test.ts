import type Redis from 'ioredis';
import type { Permission } from '@repo/contracts';
import { createAdmissionBudget } from '../../../src/modules/inbox/admissionBudget';
import { canonicalHash } from '../../../src/modules/inbox/canonical';
import { retryMessage } from '../../../src/modules/inbox/outbound';
import { submit } from '../../../src/modules/inbox/messages';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const WORKSPACE = '20000000-0000-4000-8000-000000000001';
const MEMBER = '20000000-0000-4000-8000-000000000002';
const USER = '20000000-0000-4000-8000-000000000003';
const now = new Date();
const allowed = [[{ status: 'active' }], [{ role: 'agent' }]];
const channel = { type: 'whatsapp', status: 'connected', connectedAt: now, isCoexistence: true };
const thread = { id: 't', channelId: 'c', lastIncomingAt: now, contactId: 'person' };
const contact = { id: 'person', identityRef: '919999999999', phoneE164: '+919999999999' };
const request = {
  conversationId: 't',
  memberId: MEMBER,
  actorUserId: USER,
  permissions: ['inbox.reply'] as Permission[],
  clientMessageId: 'key',
  kind: 'text',
  content: 'reply',
  isPrivate: false,
} as const;
const prefix = [...allowed, [thread], [channel], [], [], [thread], [contact]];
const settings = { namespace: 'test', memberLimit: 2, workspaceLimit: 3 };

describe('admission budget adapter', () => {
  const evalMock = jest.fn();
  const redis = { eval: evalMock } as unknown as Pick<Redis, 'eval'>;

  beforeEach(() => evalMock.mockReset());

  it('isolates namespace/workspace and member while invoking one script per admission', async () => {
    evalMock.mockResolvedValue(1);
    const consume = createAdmissionBudget({ ...settings, redis });
    await consume(WORKSPACE, MEMBER);
    await consume(WORKSPACE, USER);
    await consume(USER, MEMBER);
    await createAdmissionBudget({ ...settings, namespace: 'other', redis })(WORKSPACE, MEMBER);
    expect(evalMock).toHaveBeenCalledTimes(4);
    const [first, second, third, fourth] = evalMock.mock.calls;
    expect(first?.slice(1)).toEqual([
      1,
      expect.stringMatching(/^inbox:admission:[a-f0-9]{64}$/),
      expect.stringMatching(/^member:[a-f0-9]{64}$/),
      3,
      2,
    ]);
    expect(first?.[2]).toBe(second?.[2]);
    expect(first?.[3]).not.toBe(second?.[3]);
    expect(first?.[2]).not.toBe(third?.[2]);
    expect(first?.[2]).not.toBe(fourth?.[2]);
    expect(JSON.stringify(evalMock.mock.calls)).not.toContain(MEMBER);
  });

  it.each([undefined, 0, -1, 0.5, NaN, Infinity])(
    'refuses invalid configuration %s before Redis',
    async (memberLimit) => {
      await expect(
        createAdmissionBudget({ ...settings, memberLimit, redis })(WORKSPACE, MEMBER)
      ).rejects.toThrow('service_unavailable');
      expect(evalMock).not.toHaveBeenCalled();
    }
  );

  it.each([0, -1, null, '1', {}, 2])(
    'maps only definite exhaustion to 429 code (%s)',
    async (result) => {
      evalMock.mockResolvedValue(result);
      await expect(
        createAdmissionBudget({ ...settings, redis })(WORKSPACE, MEMBER)
      ).rejects.toThrow(result === 0 ? 'rate_limited' : 'service_unavailable');
    }
  );

  it('hides Redis exceptions and does not retry an uncertain charge', async () => {
    evalMock.mockRejectedValue(new Error('secret payload'));
    await expect(createAdmissionBudget({ ...settings, redis })(WORKSPACE, MEMBER)).rejects.toThrow(
      /^service_unavailable$/
    );
    expect(evalMock).toHaveBeenCalledTimes(1);
  });
});

describe('provider send admission boundary', () => {
  it('refuses before message/outbox writes after identity and actor validation', async () => {
    const admission = jest.fn().mockRejectedValue(new Error('rate_limited'));
    const { db, calls } = createFakeDatabase(prefix);
    await expect(submit(WORKSPACE, db, request, true, admission)).rejects.toThrow('rate_limited');
    expect(admission).toHaveBeenCalledWith(WORKSPACE, MEMBER);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'update')).toHaveLength(0);
  });

  it('does not consume for invalid actors or idempotent replays', async () => {
    const admission = jest.fn();
    const denied = createFakeDatabase([allowed[0], []]);
    await expect(submit(WORKSPACE, denied.db, request, true, admission)).rejects.toThrow(
      'workspace_not_found'
    );
    const requestHash = canonicalHash('t', MEMBER, USER, 'text', false, { content: 'reply' });
    const replay = createFakeDatabase([...prefix.slice(0, 5), [{ id: 'existing', requestHash }]]);
    expect(await submit(WORKSPACE, replay.db, request, true, admission)).toMatchObject({
      replayed: true,
    });
    expect(admission).not.toHaveBeenCalled();
    expect(argsOf(replay.calls, 'insert')).toHaveLength(0);
  });
});

describe('retry and note admission boundary', () => {
  it('refuses a validated retry before the outbox or message is updated', async () => {
    const admission = jest.fn().mockRejectedValue(new Error('service_unavailable'));
    const message = {
      id: 'm',
      channelId: 'c',
      kind: 'text',
      isPrivate: false,
      partialDelivery: false,
      sendAbandoned: false,
      senderMemberId: MEMBER,
      requestHash: 'original',
      replayExpiresAt: null,
    };
    const row = {
      id: 'o',
      memberId: MEMBER,
      status: 'failed',
      retryBlocked: false,
      partsAccepted: 0,
      requestPayload: { content: 'reply' },
      templateName: null,
      templateLanguage: null,
    };
    const reads = [
      ...allowed,
      [{ channelId: 'c' }],
      [channel],
      [message],
      [row],
      [],
      [
        {
          channelStatus: 'connected',
          channelType: 'whatsapp',
          lastIncomingAt: now,
          identityRef: contact.identityRef,
          phone: contact.phoneE164,
          hold: false,
        },
      ],
    ];
    const { db, calls } = createFakeDatabase(reads);
    await expect(
      retryMessage(
        WORKSPACE,
        db,
        {
          conversationId: 't',
          messageId: 'm',
          memberId: MEMBER,
          actorUserId: USER,
          permissions: ['inbox.reply'],
          acknowledgeDuplicate: false,
        },
        true,
        admission
      )
    ).rejects.toThrow('service_unavailable');
    expect(admission).toHaveBeenCalledWith(WORKSPACE, MEMBER);
    expect(argsOf(calls, 'update')).toHaveLength(0);
  });
  it('admits private notes even when provider sends and the budget are unavailable', async () => {
    const admission = jest.fn().mockRejectedValue(new Error('service_unavailable'));
    const { db, calls } = createFakeDatabase([
      ...prefix.slice(0, 7),
      [{ seq: '5' }],
      [{ ...request, id: 'note', isPrivate: true }],
    ]);
    await expect(
      submit(WORKSPACE, db, { ...request, isPrivate: true }, false, admission)
    ).resolves.toMatchObject({ replayed: false, message: { id: 'note' } });
    expect(admission).not.toHaveBeenCalled();
    expect(argsOf(calls, 'insert')).toHaveLength(1);
  });
});
