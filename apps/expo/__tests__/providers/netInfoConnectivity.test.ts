import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { onlineManager } from '@tanstack/react-query';

import { createConnectivityMonitor } from '@/providers/connectivity';
import { createNetInfoConnectivityPort } from '@/providers/netInfoConnectivity.native';

// The generic module is web-only; mock NetInfo's native module and inject every health transport.

jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    configure: jest.fn(),
    refresh: jest.fn(),
    addEventListener: jest.fn(),
    fetch: jest.fn(),
  },
}));

const connected = { isConnected: true, isInternetReachable: false } as NetInfoState; // iOS without external probe
const uncertain = { isConnected: null, isInternetReachable: null } as NetInfoState;
const offline = { isConnected: false, isInternetReachable: false } as NetInfoState;
const base = 'https://api.example.test';

function healthResponse() {
  const response = Response.json({ status: 'ok' });
  Object.defineProperty(response, 'url', { value: base + '/health' });
  return response;
}

function deferred<T>() {
  let resolve: (state: T) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function flush() {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

describe('staged native link and first-party reachability adapter', () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    jest.mocked(NetInfo.refresh).mockReset();
    jest.mocked(NetInfo.addEventListener).mockReset();
  });

  it('does not configure or request anything on web', () => {
    const fetcher = jest.fn();
    const { createNetInfoConnectivityPort: createWebPort } = jest.requireActual<
      typeof import('@/providers/netInfoConnectivity')
    >('@/providers/netInfoConnectivity.ts');
    expect(createWebPort(base, { fetcher })).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    expect(NetInfo.configure).not.toHaveBeenCalled();
  });

  it('ignores cached positive, requires actual fresh service proof even on iOS, and closes immediately on loss', async () => {
    const fetcher = jest.fn().mockResolvedValue(healthResponse());
    const port = createNetInfoConnectivityPort(base, { fetcher });
    const configuration = jest.mocked(NetInfo.configure).mock.calls[0]?.[0];
    expect(configuration?.reachabilityShouldRun?.()).toBe(false);
    expect(configuration?.useNativeReachability).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    const pending = deferred<NetInfoState>();
    jest.mocked(NetInfo.refresh).mockReturnValueOnce(pending.promise);
    let send: (state: NetInfoState) => void = () => undefined;
    const unsubscribe = jest.fn();
    jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
      send = listener;
      listener(connected);
      return unsubscribe;
    });
    const monitor = createConnectivityMonitor(port);
    monitor.start('active');
    expect(onlineManager.isOnline()).toBe(false);
    await flush();
    expect(fetcher).not.toHaveBeenCalled();
    pending.resolve(connected);
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(onlineManager.isOnline()).toBe(true);
    send(offline);
    expect(onlineManager.isOnline()).toBe(false);
    send(uncertain);
    expect(monitor.getStatus()).toBe('unknown');
    expect(NetInfo.fetch).not.toHaveBeenCalled();
    monitor.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('serializes foreground refreshes and ignores prior positive broadcasts and old link callbacks', async () => {
    const first = deferred<NetInfoState>();
    const second = deferred<NetInfoState>();
    jest
      .mocked(NetInfo.refresh)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const fetcher = jest.fn().mockResolvedValue(healthResponse());
    const sends: ((state: NetInfoState) => void)[] = [];
    jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
      sends.push(listener);
      listener(connected);
      return jest.fn();
    });
    const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
    monitor.start('active');
    await flush();
    monitor.handleAppState('inactive');
    monitor.handleAppState('active');
    await flush();
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
    sends[1]?.(connected);
    first.resolve(connected);
    await flush();
    expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(onlineManager.isOnline()).toBe(false);
    second.resolve(connected);
    await flush();
    expect(onlineManager.isOnline()).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    sends[0]?.(offline);
    expect(onlineManager.isOnline()).toBe(true);
    monitor.stop();
  });

  it('aborts old health checks on inactive transition, denies a late positive, and uses new proof', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const fetcher = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    jest.mocked(NetInfo.refresh).mockResolvedValue(connected);
    jest.mocked(NetInfo.addEventListener).mockImplementation(() => jest.fn());
    const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
    monitor.start('active');
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(1);
    monitor.handleAppState('inactive');
    expect(fetcher.mock.calls[0]?.[1].signal.aborted).toBe(true);
    monitor.handleAppState('active');
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
    first.resolve(healthResponse());
    await flush();
    expect(onlineManager.isOnline()).toBe(false);
    second.resolve(healthResponse());
    await flush();
    expect(onlineManager.isOnline()).toBe(true);
    monitor.stop();
  });

  it('requires a new service proof after a positive link event without polling or reusing an old result', async () => {
    const second = deferred<Response>();
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(healthResponse())
      .mockReturnValueOnce(second.promise);
    jest.mocked(NetInfo.refresh).mockResolvedValue(connected);
    let send: (state: NetInfoState) => void = () => undefined;
    jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
      send = listener;
      listener(connected);
      return jest.fn();
    });
    const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
    monitor.start('active');
    await flush();
    expect(onlineManager.isOnline()).toBe(true);
    send(connected);
    expect(onlineManager.isOnline()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    second.resolve(healthResponse());
    await flush();
    expect(onlineManager.isOnline()).toBe(true);
    expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
    monitor.stop();
    send(connected);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('queues one fresh proof after a reconnect retires a pending refresh, ignoring its own broadcasts', async () => {
    const first = deferred<NetInfoState>();
    const recovery = deferred<NetInfoState>();
    jest
      .mocked(NetInfo.refresh)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(recovery.promise);
    const fetcher = jest.fn().mockResolvedValue(healthResponse());
    let send: (state: NetInfoState) => void = () => undefined;
    jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
      send = listener;
      listener(connected);
      return jest.fn();
    });
    const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
    try {
      monitor.start('active');
      await flush();
      send(offline);
      send(connected);
      send(connected);
      expect(onlineManager.isOnline()).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
      first.resolve(connected);
      await flush();
      expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
      expect(fetcher).not.toHaveBeenCalled();
      // The recovery's own broadcast is not proof and does not create another recovery.
      send(connected);
      recovery.resolve(connected);
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(NetInfo.refresh).toHaveBeenCalledTimes(2);
      expect(onlineManager.isOnline()).toBe(true);
    } finally {
      monitor.stop();
      first.resolve(connected);
      recovery.resolve(connected);
      await flush();
    }
  });

  it.each(['offline', 'inactive'] as const)(
    'retires queued reconnect proof on a newer %s before the outstanding SDK refresh settles',
    async (retirement) => {
      const first = deferred<NetInfoState>();
      jest.mocked(NetInfo.refresh).mockReturnValueOnce(first.promise);
      const fetcher = jest.fn().mockResolvedValue(healthResponse());
      let send: (state: NetInfoState) => void = () => undefined;
      jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
        send = listener;
        listener(connected);
        return jest.fn();
      });
      const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
      try {
        monitor.start('active');
        await flush();
        send(offline);
        send(connected);
        if (retirement === 'offline') send(offline);
        else monitor.handleAppState('inactive');
        first.resolve(connected);
        await flush();
        expect(NetInfo.refresh).toHaveBeenCalledTimes(1);
        expect(fetcher).not.toHaveBeenCalled();
        expect(onlineManager.isOnline()).toBe(false);
      } finally {
        monitor.stop();
        first.resolve(connected);
        await flush();
      }
    }
  );

  it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])(
    'newer offline delivery wins when a health continuation and the event interleave at microtask %s',
    async (boundary) => {
      const check = deferred<Response>();
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(healthResponse())
        .mockReturnValueOnce(check.promise);
      jest.mocked(NetInfo.refresh).mockResolvedValue(connected);
      let send: (state: NetInfoState) => void = () => undefined;
      jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
        send = listener;
        listener(connected);
        return jest.fn();
      });
      const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
      try {
        monitor.start('active');
        await flush();
        expect(onlineManager.isOnline()).toBe(true);
        send(connected);
        expect(onlineManager.isOnline()).toBe(false);
        check.resolve(healthResponse());
        let delivery = Promise.resolve();
        for (let step = 0; step < boundary; step += 1) delivery = delivery.then(() => undefined);
        await delivery.then(() => send(offline));
        await flush();
        expect(onlineManager.isOnline()).toBe(false);
        expect(monitor.getStatus()).toBe('offline');
      } finally {
        monitor.stop();
      }
    }
  );
  it('publishes only fresh native service generations and retires them synchronously through refresh and ABA', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const third = deferred<Response>();
    const fetcher = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    jest.mocked(NetInfo.refresh).mockResolvedValue(connected);
    let send: (state: NetInfoState) => void = () => undefined;
    const release = jest.fn();
    jest.mocked(NetInfo.addEventListener).mockImplementation((listener) => {
      send = listener;
      listener(connected);
      return release;
    });
    const monitor = createConnectivityMonitor(createNetInfoConnectivityPort(base, { fetcher }));
    const proof = monitor.proof;
    const observed: (number | null)[] = [];
    const unsubscribe = proof.subscribe(() => observed.push(proof.getSnapshot()));
    try {
      monitor.start('active');
      expect(proof.getSnapshot()).toBeNull();
      await flush();
      expect(proof.getSnapshot()).toBeNull();
      first.resolve(healthResponse());
      await flush();
      const initial = proof.getSnapshot();
      expect(initial).not.toBeNull();
      expect(proof.getSnapshot()).toBe(initial);

      monitor.refresh();
      expect(proof.getSnapshot()).toBeNull();
      expect(onlineManager.isOnline()).toBe(false);
      await flush();
      expect(fetcher).toHaveBeenCalledTimes(2);
      send(offline);
      send(connected);
      expect(proof.getSnapshot()).toBeNull();
      second.resolve(healthResponse());
      await flush();
      expect(proof.getSnapshot()).toBeNull();
      expect(fetcher).toHaveBeenCalledTimes(3);
      third.resolve(healthResponse());
      await flush();
      const recovered = proof.getSnapshot();
      expect(recovered).not.toBeNull();
      expect(recovered!).toBeGreaterThan(initial!);
      expect(observed).toEqual([initial, null, recovered]);

      monitor.stop();
      expect(proof.getSnapshot()).toBeNull();
      expect(release).toHaveBeenCalledTimes(1);
      send(connected);
      await flush();
      expect(proof.getSnapshot()).toBeNull();
      expect(fetcher).toHaveBeenCalledTimes(3);
      unsubscribe();
      expect(observed).toEqual([initial, null, recovered, null]);
    } finally {
      monitor.stop();
      unsubscribe();
      first.resolve(healthResponse());
      second.resolve(healthResponse());
      third.resolve(healthResponse());
      await flush();
    }
  });
});
