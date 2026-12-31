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
});
