import { createShutdown } from '../../../../src/shutdown';
import { parseEnv } from '../../../../src/env';
import { isOutboundSenderEnabled } from '../../../../src/env/utils';
import { createInboxLoops } from '../../../../src/modules/inbox/loops/inboxLoops';
import type { OutboxSenderDependencies } from '../../../../src/modules/inbox/loops/outboxSender';

const senderDeps = {} as OutboxSenderDependencies;
const stops = () => ({
  drain: jest.fn(async () => undefined),
  sender: jest.fn(async () => undefined),
});

// Build loops over fake starters so no database, Redis or provider is involved.
function loopsWith(options: { loopsEnabled: boolean; senderDeps?: OutboxSenderDependencies }) {
  const stop = stops();
  const startDrain = jest.fn(() => stop.drain);
  const startSender = jest.fn((_deps: OutboxSenderDependencies) => stop.sender);
  return {
    ...createInboxLoops({ ...options, startDrain, startSender }),
    startDrain,
    startSender,
    stop,
  };
}

describe('createInboxLoops', () => {
  it('starts nothing and accepts no provider sends when the loops are off', () => {
    const loops = loopsWith({ loopsEnabled: false });
    expect(loops.providerSends).toBe(false);
    expect(loops.start()).toBeUndefined();
    expect(loops.startDrain).not.toHaveBeenCalled();
    expect(loops.startSender).not.toHaveBeenCalled();
  });

  it('runs and stops the receive drain alone when the sender is not enabled', async () => {
    const loops = loopsWith({ loopsEnabled: true });
    expect(loops.providerSends).toBe(false);
    const stop = loops.start();
    expect(loops.startDrain).toHaveBeenCalledTimes(1);
    expect(loops.startSender).not.toHaveBeenCalled();
    await stop?.();
    expect(loops.stop.drain).toHaveBeenCalledTimes(1);
    expect(loops.stop.sender).not.toHaveBeenCalled();
  });

  it('starts the sender only with its dependencies and stops both loops together', async () => {
    const loops = loopsWith({ loopsEnabled: true, senderDeps });
    expect(loops.providerSends).toBe(true);
    const stop = loops.start();
    expect(loops.startSender).toHaveBeenCalledWith(senderDeps);
    await stop?.();
    expect(loops.stop.drain).toHaveBeenCalledTimes(1);
    expect(loops.stop.sender).toHaveBeenCalledTimes(1);
  });

  it('never starts the sender when the loops are off, even with dependencies', () => {
    const loops = loopsWith({ loopsEnabled: false, senderDeps });
    expect(loops.providerSends).toBe(false);
    expect(loops.start()).toBeUndefined();
    expect(loops.startSender).not.toHaveBeenCalled();
  });

  it.each(['sync', 'async'] as const)(
    'holds process shutdown until the sender settles despite drain failure (%s)',
    async (failure) => {
      let finish!: () => void;
      const drain = jest.fn(() => {
        const error = new Error('synthetic private failure');
        if (failure === 'sync') throw error;
        return Promise.reject(error);
      });
      const sender = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
      const loops = createInboxLoops({
        loopsEnabled: true,
        senderDeps,
        startDrain: () => drain,
        startSender: () => sender,
      });
      const stop = loops.start()!;
      const closeClients = jest.fn(async () => undefined);
      const shutdown = createShutdown(async () => undefined, stop, closeClients);
      const stopping = shutdown();
      const observed = jest.fn();
      void stopping.catch(observed);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drain).toHaveBeenCalledTimes(1);
      expect(sender).toHaveBeenCalledTimes(1);
      expect(stop()).toBe(stop());
      expect(observed).not.toHaveBeenCalled();
      expect(closeClients).not.toHaveBeenCalled();
      finish();
      await expect(stopping).rejects.toThrow('shutdown_stop_failed');
      expect(closeClients).not.toHaveBeenCalled();
      expect(shutdown()).toBe(stopping);
    }
  );

  it('waits for every loop before shutdown completes', async () => {
    let finished = false;
    const loops = createInboxLoops({
      loopsEnabled: true,
      senderDeps,
      startDrain: () => async () => undefined,
      startSender: () => async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        finished = true;
      },
    });
    await loops.start()?.();
    expect(finished).toBe(true);
  });
});

describe('default rollout wiring', () => {
  const base = {
    REDIS_URL: 'redis://localhost:6379',
    DATABASE_URL: 'postgres://localhost/example',
    BETTER_AUTH_URL: 'http://localhost:3001',
    BETTER_AUTH_SECRET: 'test-only-secret-with-at-least-32-characters',
    META_APP_ID: 'id',
    META_APP_SECRET: 'secret',
    META_WEBHOOK_VERIFY_TOKEN: 'token',
    META_GRAPH_API_VERSION: 'v23.0',
    INBOX_SECRETS_ENCRYPTION_KEY: 'key-material',
    INBOX_SECRETS_KEY_ID: 'k1',
  };
  // Mirror index.ts: the sender dependencies exist only when the flag helper says so.
  const wire = (extra: Record<string, string>) => {
    const env = parseEnv({ ...base, ...extra });
    return createInboxLoops({
      loopsEnabled: env.INBOX_LOOPS_ENABLED,
      senderDeps: isOutboundSenderEnabled(env) ? senderDeps : undefined,
      startDrain: () => async () => undefined,
      startSender: () => async () => undefined,
    });
  };

  it('keeps provider admission off with the loops on and the sender flag unset', () => {
    expect(wire({ INBOX_LOOPS_ENABLED: 'true' }).providerSends).toBe(false);
    expect(wire({}).providerSends).toBe(false);
  });

  it('opens provider admission only when both flags are on', () => {
    expect(
      wire({ INBOX_LOOPS_ENABLED: 'true', INBOX_OUTBOUND_SENDER_ENABLED: 'true' }).providerSends
    ).toBe(true);
  });
});
