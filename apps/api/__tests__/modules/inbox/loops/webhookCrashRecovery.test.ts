import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import { createInboxLoops } from '../../../../src/modules/inbox/loops/inboxLoops';
import { claim, drainOne, startDrain } from '../../../../src/modules/inbox/loops/webhookDrain';
import { argsOf, createFakeDatabase } from '../../../utils/fakeDatabase';

const RECEIPT = {
  id: 'fixture-receipt',
  workspaceId: 'fixture-workspace',
  channelId: 'fixture-channel',
  providerEventRef: 'fixture-provider-ref',
  source: 'whatsapp',
  status: 'processing',
  eventType: 'message_status',
  payloadRedacted: { type: 'message_status', status: 'read' },
  attempts: 7,
};

/** Renders a recorded Drizzle predicate to inspect actual bound values, not simulated SQL results. */
function predicate(value: unknown) {
  return new PgDialect().sqlToQuery(value as SQL);
}

describe('webhook crash recovery boundaries (recorded-query fake)', () => {
  it('binds a scoped claim to WhatsApp, the requested channel and event, including expired processing', async () => {
    const { db, calls } = createFakeDatabase([[]]);
    await expect(
      claim(db, { channelId: RECEIPT.channelId, providerEventRef: RECEIPT.providerEventRef })
    ).resolves.toBeUndefined();
    const where = argsOf(calls, 'where')[0]?.[0];
    const query = predicate(where);
    expect(query.params).toEqual(
      expect.arrayContaining([
        'whatsapp',
        RECEIPT.channelId,
        RECEIPT.providerEventRef,
        'pending',
        'failed',
        'processing',
      ])
    );
    expect(query.sql).toContain('locked_until');
    expect(argsOf(calls, 'for')).toEqual([['update', { skipLocked: true }]]);
    expect(argsOf(calls, 'set')).toEqual([]);
  });

  it('does not try to project an exhausted crash lease and fences the terminal update', async () => {
    const { db, calls } = createFakeDatabase([
      [{ id: RECEIPT.id }],
      [RECEIPT],
      [{ id: RECEIPT.id }],
    ]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(await drainOne(db)).toBe(true);
      expect(argsOf(calls, 'set')).toMatchObject([
        [{ status: 'processing' }],
        [{ status: 'dead', lastErrorCode: 'lease_expired', lockedUntil: null }],
      ]);
      const terminal = predicate(argsOf(calls, 'where').at(-1)?.[0]);
      expect(terminal.params).toEqual(
        expect.arrayContaining([
          RECEIPT.workspaceId,
          RECEIPT.channelId,
          RECEIPT.id,
          'processing',
          RECEIPT.attempts,
        ])
      );
      expect(terminal.sql).toContain('clock_timestamp()');
      expect(argsOf(calls, 'insert')).toHaveLength(0);
      expect(argsOf(calls, 'for')).toHaveLength(1);
      expect(warn.mock.calls).toEqual([['inbox.webhook.dead', { errorCode: 'lease_expired' }]]);
    } finally {
      warn.mockRestore();
    }
  });

  it('waits for an in-flight claim during receive-only shutdown and never starts a sender', async () => {
    jest.useFakeTimers();
    let release!: (rows: unknown[]) => void;
    const pending = new Promise<unknown[]>((resolve) => {
      release = resolve;
    });
    const { db, calls } = createFakeDatabase([pending]);
    const startSender = jest.fn(() => async () => undefined);
    const loops = createInboxLoops({
      loopsEnabled: true,
      startDrain: () => startDrain(db),
      startSender,
    });
    try {
      let stopped = false;
      const stopping = loops.start()!().then(() => {
        stopped = true;
      });
      await jest.advanceTimersByTimeAsync(0);
      expect(stopped).toBe(false);
      expect(startSender).not.toHaveBeenCalled();
      expect(loops.providerSends).toBe(false);
      release([]);
      await jest.advanceTimersByTimeAsync(1000);
      await stopping;
      expect(stopped).toBe(true);
      await jest.advanceTimersByTimeAsync(3000);
      expect(argsOf(calls, 'for')).toEqual([['update', { skipLocked: true }]]);
      expect(argsOf(calls, 'set')).toHaveLength(0);
    } finally {
      release([]);
      jest.useRealTimers();
    }
  });
});
