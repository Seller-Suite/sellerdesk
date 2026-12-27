import { drainOne, startDrain } from '../../../../src/modules/inbox/loops/webhookDrain';
import { argsOf, createFakeDatabase } from '../../../utils/fakeDatabase';

const CHANNEL = { type: 'whatsapp', status: 'connected', isCoexistence: true };
const STATUS = {
  id: 'event',
  workspaceId: 'w',
  channelId: 'c',
  source: 'whatsapp',
  providerEventRef: 'out',
  eventType: 'message_status',
  payloadRedacted: { type: 'message_status', status: 'read' },
  status: 'processing',
  attempts: 1,
};

// Model the two claim queries before each processing transaction.
function claimed(row: typeof STATUS | Record<string, unknown>, ...steps: unknown[]) {
  return createFakeDatabase([[{ id: 'event' }], [row], ...steps]);
}

it('stops polling after the in-flight empty claim', async () => {
  const { db, calls } = createFakeDatabase([[]]);
  const stop = startDrain(db);
  await stop();
  expect(argsOf(calls, 'for')).toEqual([['update', { skipLocked: true }]]);
  expect(argsOf(calls, 'set')).toHaveLength(0);
});

it('does not complete a superseded status claim', async () => {
  const { db, calls } = claimed(STATUS, [CHANNEL], []);
  expect(await drainOne(db)).toBe(true);
  expect(argsOf(calls, 'set')).toHaveLength(1);
});

it('holds an uncorrelated status and completes a correlated replay without regressing it', async () => {
  const held = claimed(STATUS, [CHANNEL], [STATUS], [], [], [{ id: 'event' }]);
  await drainOne(held.db);
  expect(argsOf(held.calls, 'set')[1]).toMatchObject([
    { status: 'failed', lastErrorCode: 'status_held', lockedUntil: null },
  ]);
  const replay = claimed(
    STATUS,
    [CHANNEL],
    [STATUS],
    [{ id: 'm' }],
    [{ channelId: 'c' }],
    [CHANNEL],
    [{ deliveryStatus: 'read' }],
    [],
    [],
    [],
    []
  );
  await drainOne(replay.db);
  expect(argsOf(replay.calls, 'set')).toMatchObject([
    [{ status: 'processing' }],
    [{ status: 'done', payloadRedacted: null, lockedUntil: null }],
  ]);
});

it('resolves a status for an earlier attempt through the recorded attempts', async () => {
  const { db, calls } = claimed(
    STATUS,
    [CHANNEL],
    [STATUS],
    [],
    [{ id: 'm' }],
    [{ channelId: 'c' }],
    [CHANNEL],
    [{ deliveryStatus: 'read' }],
    [],
    [],
    [],
    []
  );
  await drainOne(db);
  expect(argsOf(calls, 'set')).toMatchObject([
    [{ status: 'processing' }],
    [{ status: 'done', payloadRedacted: null, lockedUntil: null }],
  ]);
});

it.each([
  { eventType: 'echo_message', timestamp: 1700000000000, duplicate: true },
  { eventType: 'inbound_message', timestamp: undefined, duplicate: false },
])(
  'finishes a duplicate echo but backs off on unresolved identity ($eventType)',
  async ({ eventType, timestamp, duplicate }) => {
    const row = {
      ...STATUS,
      eventType,
      payloadRedacted: {
        type: eventType,
        timestamp,
        aliases: [],
        parts: [{ kind: 'text', content: 'Hello' }],
      },
    };
    const { db, calls } = claimed(
      row,
      [CHANNEL],
      [row],
      [CHANNEL],
      duplicate ? [{ id: 'm' }] : [],
      [{ id: 'event' }]
    );
    await drainOne(db);
    expect(argsOf(calls, 'insert')).toHaveLength(0);
    expect(argsOf(calls, 'set')[1]).toMatchObject([
      duplicate
        ? { status: 'done', payloadRedacted: null }
        : { status: 'failed', lastErrorCode: 'identity_held' },
    ]);
  }
);

it('warns only for a successful terminal transition and never includes payload data', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    for (const attempts of [6, 7]) {
      const row = { ...STATUS, attempts, eventType: 'echo_message', providerEventRef: 'canary' };
      const { db, calls } = claimed(row, attempts === 6 ? [{ id: 'event' }] : []);
      await drainOne(db);
      expect(argsOf(calls, 'set')[1]).toMatchObject([
        { status: 'dead', lastErrorCode: attempts === 6 ? 'invalid_receipt' : 'lease_expired' },
      ]);
    }
    expect(warn.mock.calls).toEqual([['inbox.webhook.dead']]);
  } finally {
    warn.mockRestore();
  }
});
