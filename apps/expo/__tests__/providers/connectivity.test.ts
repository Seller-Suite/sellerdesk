import { onlineManager } from '@tanstack/react-query';

import { createConnectivityMonitor, toConnectivityStatus } from '@/providers/connectivity';
import type { ConnectivityStatus } from '@/providers/types';

import { OFFLINE, ONLINE, createFakeConnectivityPort } from '../utils/fakeConnectivityPort';

// Lets queued promise callbacks run.
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('toConnectivityStatus', () => {
  it.each<[unknown, ConnectivityStatus]>([
    [{ isConnected: true }, 'unknown'],
    [{ isConnected: true, isServiceReachable: true }, 'online'],
    [{ isConnected: true, isServiceReachable: null }, 'unknown'],
    [{ isConnected: true, isServiceReachable: 'yes' }, 'unknown'],
    [{ isConnected: null, isServiceReachable: false }, 'offline'],
    [{ isConnected: null, isServiceReachable: true }, 'unknown'],
    [{ isConnected: true, isServiceReachable: false }, 'offline'],
    [{ isConnected: false }, 'offline'],
    [{ isConnected: false, isServiceReachable: true }, 'offline'],
    [{ isConnected: null }, 'unknown'],
    [{}, 'unknown'],
    [null, 'unknown'],
    [undefined, 'unknown'],
    ['online', 'unknown'],
    [{ isConnected: 'yes' }, 'unknown'],
  ])('maps %j to %s', (reading, expected) => {
    expect(toConnectivityStatus(reading)).toBe(expected);
  });
});

describe('createConnectivityMonitor', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    jest.restoreAllMocks();
  });

  it('starts unknown and closed, then follows the first read', async () => {
    const fake = createFakeConnectivityPort();
    const monitor = createConnectivityMonitor(fake.port);
    expect(monitor.getStatus()).toBe('unknown');
    expect(onlineManager.isOnline()).toBe(true);

    monitor.start('active');
    expect(monitor.getStatus()).toBe('unknown');
    expect(onlineManager.isOnline()).toBe(false);

    fake.resolveRead(ONLINE);
    await flush();
    expect(monitor.getStatus()).toBe('online');
    expect(onlineManager.isOnline()).toBe(true);
    monitor.stop();
  });

  it('stays closed when the first read is offline, rejects, throws or the source cannot subscribe', async () => {
    const offline = createFakeConnectivityPort();
    const offlineMonitor = createConnectivityMonitor(offline.port);
    offlineMonitor.start('active');
    offline.resolveRead(OFFLINE);
    await flush();
    expect(offlineMonitor.getStatus()).toBe('offline');
    expect(onlineManager.isOnline()).toBe(false);
    offlineMonitor.stop();

    const rejected = createFakeConnectivityPort();
    const rejectedMonitor = createConnectivityMonitor(rejected.port);
    rejectedMonitor.start('active');
    rejected.rejectRead();
    await flush();
    expect(rejectedMonitor.getStatus()).toBe('unknown');
    expect(onlineManager.isOnline()).toBe(false);
    rejectedMonitor.stop();

    const throwing = createFakeConnectivityPort();
    jest.mocked(throwing.port.fetch).mockImplementation(() => {
      throw new Error('sync failure');
    });
    const throwingMonitor = createConnectivityMonitor(throwing.port);
    throwingMonitor.start('active');
    await flush();
    expect(throwingMonitor.getStatus()).toBe('unknown');
    throwingMonitor.stop();

    const noFeed = createFakeConnectivityPort();
    jest.mocked(noFeed.port.subscribe).mockImplementation(() => {
      throw new Error('no feed');
    });
    const noFeedMonitor = createConnectivityMonitor(noFeed.port);
    noFeedMonitor.start('active');
    await flush();
    noFeedMonitor.refresh();
    expect(noFeed.port.fetch).not.toHaveBeenCalled();
    expect(noFeedMonitor.getStatus()).toBe('unknown');
    expect(onlineManager.isOnline()).toBe(false);
    noFeedMonitor.stop();
  });

  it('retries a failed subscription only while active and fetches only after the new feed succeeds', async () => {
    const fake = createFakeConnectivityPort();
    jest.mocked(fake.port.subscribe).mockImplementationOnce(() => {
      throw new Error('temporary feed failure');
    });
    const monitor = createConnectivityMonitor(fake.port);
    try {
      monitor.start('active');
      expect(fake.port.subscribe).toHaveBeenCalledTimes(1);
      expect(fake.port.fetch).not.toHaveBeenCalled();
      monitor.refresh();
      expect(fake.port.subscribe).toHaveBeenCalledTimes(2);
      expect(fake.port.fetch).toHaveBeenCalledTimes(1);
      fake.resolveRead(ONLINE);
      await flush();
      expect(onlineManager.isOnline()).toBe(true);
      monitor.handleAppState('inactive');
      monitor.refresh();
      expect(fake.port.subscribe).toHaveBeenCalledTimes(2);
    } finally {
      monitor.stop();
    }
  });

  it('follows change events and treats a malformed event as unknown', () => {
    const fake = createFakeConnectivityPort();
    const monitor = createConnectivityMonitor(fake.port);
    monitor.start('active');

    fake.emit(ONLINE);
    expect(monitor.getStatus()).toBe('online');
    fake.emit(OFFLINE);
    expect(monitor.getStatus()).toBe('offline');
    expect(onlineManager.isOnline()).toBe(false);
    fake.emit(ONLINE);
    fake.emit(undefined as never);
    expect(monitor.getStatus()).toBe('unknown');
    monitor.stop();
  });

  it('notifies subscribers only when the status changes and stops notifying after unsubscribe', () => {
    const fake = createFakeConnectivityPort();
    const monitor = createConnectivityMonitor(fake.port);
    const listener = jest.fn();
    const unsubscribe = monitor.subscribe(listener);
    monitor.start('active');

    fake.emit(ONLINE);
    fake.emit(ONLINE);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    fake.emit(OFFLINE);
    expect(listener).toHaveBeenCalledTimes(1);
    monitor.stop();
  });

  it('drops a read that an event overtook, in either settle order', async () => {
    const fake = createFakeConnectivityPort();
    const monitor = createConnectivityMonitor(fake.port);
    monitor.start('active');

    fake.emit(OFFLINE);
    fake.resolveRead(ONLINE);
    await flush();
    expect(monitor.getStatus()).toBe('offline');

    monitor.refresh();
    monitor.refresh();
    fake.resolveRead(OFFLINE, 2);
    await flush();
    expect(monitor.getStatus()).toBe('offline');
    fake.resolveRead(ONLINE, 1);
    await flush();
    expect(monitor.getStatus()).toBe('offline');
    monitor.stop();
  });

  it('keeps the generation monotonic', async () => {
    const fake = createFakeConnectivityPort();
    const monitor = createConnectivityMonitor(fake.port);
    const seen = [monitor.getGeneration()];
    monitor.start('active');
    seen.push(monitor.getGeneration());
    fake.emit(ONLINE);
    seen.push(monitor.getGeneration());
    monitor.handleAppState('background');
    seen.push(monitor.getGeneration());
    monitor.handleAppState('active');
    seen.push(monitor.getGeneration());
    monitor.stop();
    seen.push(monitor.getGeneration());

    expect(seen.every((value, index) => index === 0 || value > seen[index - 1]!)).toBe(true);
  });

  describe('app state', () => {
    it('makes the reading unknown in the background, ignores events there and discards pending reads', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      fake.resolveRead(ONLINE);
      await flush();
      monitor.refresh();

      monitor.handleAppState('background');
      expect(monitor.getStatus()).toBe('unknown');
      expect(onlineManager.isOnline()).toBe(false);

      fake.resolveRead(ONLINE, 1);
      await flush();
      expect(monitor.getStatus()).toBe('unknown');
      fake.emit(ONLINE);
      expect(monitor.getStatus()).toBe('unknown');
      monitor.refresh();
      expect(fake.port.fetch).toHaveBeenCalledTimes(2);
      monitor.stop();
    });

    it('takes a fresh read on return to the foreground and ignores the answer to an older one', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      fake.resolveRead(ONLINE);
      await flush();

      monitor.handleAppState('background');
      monitor.handleAppState('active');
      expect(fake.port.fetch).toHaveBeenCalledTimes(2);
      expect(monitor.getStatus()).toBe('unknown');

      monitor.handleAppState('background');
      monitor.handleAppState('active');
      expect(fake.port.fetch).toHaveBeenCalledTimes(3);
      fake.resolveRead(ONLINE, 2);
      await flush();
      expect(monitor.getStatus()).toBe('online');
      fake.resolveRead(OFFLINE, 1);
      await flush();
      expect(monitor.getStatus()).toBe('online');
      monitor.stop();
    });

    it('stays unknown when the foreground read fails and recovers on the next event', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      fake.resolveRead(ONLINE);
      await flush();

      monitor.handleAppState('background');
      monitor.handleAppState('active');
      fake.rejectRead();
      await flush();
      expect(monitor.getStatus()).toBe('unknown');
      expect(onlineManager.isOnline()).toBe(false);
      fake.emit(ONLINE);
      expect(monitor.getStatus()).toBe('online');
      monitor.stop();
    });

    it.each([null, undefined, 'inactive', 'background', 'unknown'] as const)(
      'starts closed for %s, then requires a new read on active',
      async (state) => {
        const fake = createFakeConnectivityPort();
        const monitor = createConnectivityMonitor(fake.port);
        monitor.start(state);
        expect(fake.port.fetch).not.toHaveBeenCalled();
        expect(fake.port.subscribe).not.toHaveBeenCalled();
        expect(onlineManager.isOnline()).toBe(false);
        monitor.handleAppState('active');
        expect(fake.port.fetch).toHaveBeenCalledTimes(1);
        fake.resolveRead(ONLINE);
        await flush();
        expect(monitor.getStatus()).toBe('online');
        monitor.stop();
      }
    );

    it('retires inactive reads and callbacks even after a successor foreground, and ignores repeated states', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      monitor.handleAppState('inactive');
      expect(monitor.getStatus()).toBe('unknown');
      expect(onlineManager.isOnline()).toBe(false);
      const generation = monitor.getGeneration();
      monitor.handleAppState('background');
      expect(monitor.getGeneration()).toBe(generation);
      monitor.handleAppState('active');
      monitor.handleAppState('active');
      expect(fake.port.fetch).toHaveBeenCalledTimes(2);
      expect(fake.port.subscribe).toHaveBeenCalledTimes(2);
      fake.emitToSubscription(0, ONLINE);
      fake.resolveRead(ONLINE, 0);
      await flush();
      expect(monitor.getStatus()).toBe('unknown');
      fake.resolveRead(ONLINE, 1);
      await flush();
      expect(monitor.getStatus()).toBe('online');
      monitor.stop();
      monitor.handleAppState('active');
      expect(fake.port.fetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('stop', () => {
    it('releases the port once and ignores late events and late read results', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      const listener = jest.fn();
      monitor.subscribe(listener);
      monitor.start('active');
      monitor.stop();
      monitor.stop();
      const calls = listener.mock.calls.length;

      expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
      expect(onlineManager.isOnline()).toBe(true);
      fake.emitToAll(OFFLINE);
      fake.resolveRead(OFFLINE);
      await flush();
      expect(monitor.getStatus()).toBe('unknown');
      expect(onlineManager.isOnline()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(calls);
    });

    it('ignores a late read rejection without an unhandled rejection', async () => {
      const unhandled = jest.fn();
      process.on('unhandledRejection', unhandled);
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      monitor.stop();
      fake.rejectRead();
      await flush();
      await new Promise<void>((resolve) => setImmediate(() => resolve()));
      process.off('unhandledRejection', unhandled);

      expect(unhandled).not.toHaveBeenCalled();
      expect(monitor.getStatus()).toBe('unknown');
    });

    it('still stops when the port cleanup throws', () => {
      const fake = createFakeConnectivityPort();
      jest.mocked(fake.port.subscribe).mockImplementation(() => () => {
        throw new Error('cleanup failed');
      });
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      onlineManager.setOnline(false);

      expect(() => monitor.stop()).not.toThrow();
      expect(onlineManager.isOnline()).toBe(true);
    });

    it('can start again, and the first run cannot touch the second', async () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      monitor.stop();
      monitor.start('active');
      expect(fake.port.subscribe).toHaveBeenCalledTimes(2);

      fake.resolveRead(OFFLINE, 0);
      await flush();
      expect(monitor.getStatus()).toBe('unknown');
      fake.resolveRead(ONLINE, 1);
      await flush();
      expect(monitor.getStatus()).toBe('online');
      monitor.stop();
    });

    it("ignores a late event from the first run's subscription after a restart", () => {
      const fake = createFakeConnectivityPort();
      const monitor = createConnectivityMonitor(fake.port);
      monitor.start('active');
      monitor.stop();
      monitor.start('active');
      fake.emitToSubscription(1, ONLINE);
      expect(monitor.getStatus()).toBe('online');

      fake.emitToSubscription(0, OFFLINE);
      expect(monitor.getStatus()).toBe('online');
      expect(onlineManager.isOnline()).toBe(true);
      monitor.stop();
    });
  });

  describe('several monitors', () => {
    it('lets the newest running monitor own onlineManager and hands it back as monitors stop', () => {
      const first = createFakeConnectivityPort();
      const second = createFakeConnectivityPort();
      const firstMonitor = createConnectivityMonitor(first.port);
      const secondMonitor = createConnectivityMonitor(second.port);

      firstMonitor.start('active');
      first.emit(ONLINE);
      expect(onlineManager.isOnline()).toBe(true);

      secondMonitor.start('active');
      expect(onlineManager.isOnline()).toBe(false);
      first.emit(ONLINE);
      expect(onlineManager.isOnline()).toBe(false);
      second.emit(ONLINE);
      expect(onlineManager.isOnline()).toBe(true);

      second.emit(OFFLINE);
      expect(onlineManager.isOnline()).toBe(false);
      secondMonitor.stop();
      expect(onlineManager.isOnline()).toBe(false);
      first.emit(ONLINE);
      expect(onlineManager.isOnline()).toBe(true);
      first.emit(OFFLINE);
      expect(onlineManager.isOnline()).toBe(false);
      firstMonitor.stop();
      expect(onlineManager.isOnline()).toBe(true);
    });

    it('retires older proof, deferred reads and old feeds on ownership transfer; handback needs a fresh read', async () => {
      const first = createFakeConnectivityPort();
      const second = createFakeConnectivityPort();
      const a = createConnectivityMonitor(first.port);
      const b = createConnectivityMonitor(second.port);
      try {
        a.start('active');
        first.emit(ONLINE);
        const original = a.proof.getSnapshot()!;
        expect(original).not.toBeNull();
        a.refresh();
        b.start('active');
        expect(a.proof.getSnapshot()).toBeNull();
        expect(b.proof.getSnapshot()).toBeNull();
        first.emit(ONLINE);
        a.refresh();
        expect(first.port.fetch).toHaveBeenCalledTimes(2);
        expect(a.proof.getSnapshot()).toBeNull();
        second.emit(ONLINE);
        expect(b.proof.getSnapshot()).not.toBeNull();
        b.stop();
        expect(b.proof.getSnapshot()).toBeNull();
        expect(onlineManager.isOnline()).toBe(false);
        expect(a.proof.getSnapshot()).toBeNull();
        expect(first.port.subscribe).toHaveBeenCalledTimes(2);
        expect(first.port.fetch).toHaveBeenCalledTimes(3);
        first.emitToSubscription(0, ONLINE);
        first.resolveRead(ONLINE, 1);
        await flush();
        expect(a.getStatus()).toBe('unknown');
        expect(a.proof.getSnapshot()).toBeNull();
        expect(onlineManager.isOnline()).toBe(false);
        first.resolveRead(ONLINE, 2);
        await flush();
        expect(a.proof.getSnapshot()!).toBeGreaterThan(original);
        expect(onlineManager.isOnline()).toBe(true);
      } finally {
        b.stop();
        a.stop();
      }
    });

    it('lets the older monitor stop first without disturbing the newer one', () => {
      const first = createFakeConnectivityPort();
      const second = createFakeConnectivityPort();
      const firstMonitor = createConnectivityMonitor(first.port);
      const secondMonitor = createConnectivityMonitor(second.port);
      firstMonitor.start('active');
      secondMonitor.start('active');
      second.emit(OFFLINE);

      firstMonitor.stop();
      expect(onlineManager.isOnline()).toBe(false);
      expect(second.liveListenerCount()).toBe(1);
      second.emit(ONLINE);
      expect(onlineManager.isOnline()).toBe(true);
      secondMonitor.stop();
      expect(onlineManager.isOnline()).toBe(true);
    });
  });
});
