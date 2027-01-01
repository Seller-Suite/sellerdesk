import {
  onlineManager,
  useMutation,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Component, useEffect, useSyncExternalStore, type PropsWithChildren } from 'react';
import { AppState, Platform, Text, type AppStateStatus } from 'react-native';

import {
  QueryProvider,
  createQueryClient,
  useNativeConnectionProof,
} from '@/providers/queryProvider';
import type { NativeConnectionProof } from '@/providers/types';

import { OFFLINE, ONLINE, createFakeConnectivityPort } from '../utils/fakeConnectivityPort';

const mounts = jest.fn();
const unmounts = jest.fn();
const probed: { client?: QueryClient } = {};

// Stands in for the private app tree: counts mounts so a test can prove it never rendered.
function PrivateChild() {
  const client = useQueryClient();
  useEffect(() => {
    mounts();
    probed.client = client;
    return () => unmounts();
  }, [client]);
  return <Text>private area</Text>;
}

// Lets queued promise callbacks and state updates settle.
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

// Replaces AppState's listener registration so a test can fire state changes; returns the live listeners and the remove spy.
function captureAppState() {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.push(listener);
    return { remove };
  });
  return {
    remove,
    listenerCount: () => listeners.length,
    send: (state: AppStateStatus) => listeners.forEach((listener) => listener(state)),
  };
}

// Jest's React Native mock exposes currentState as a function; model the real property exactly as the existing Inbox fixture does.
const initialAppStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');
function setInitialAppState(state: AppStateStatus) {
  Object.defineProperty(AppState, 'currentState', {
    configurable: true,
    writable: true,
    value: state,
  });
}

describe('QueryProvider startup connectivity', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    setInitialAppState('active');
  });

  afterEach(() => {
    mounts.mockClear();
    unmounts.mockClear();
    probed.client = undefined;
    onlineManager.setOnline(true);
    jest.restoreAllMocks();
    if (initialAppStateDescriptor)
      Object.defineProperty(AppState, 'currentState', initialAppStateDescriptor);
  });

  it('keeps private children unmounted until the first online reading', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider userId="user-a" connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );

    expect(screen.queryByText('private area')).toBeNull();
    expect(screen.getByText(/Waiting for a connection/)).toBeOnTheScreen();
    expect(mounts).not.toHaveBeenCalled();
    expect(onlineManager.isOnline()).toBe(false);

    fake.resolveRead(ONLINE);
    await settle();
    expect(screen.getByText('private area')).toBeOnTheScreen();
    expect(mounts).toHaveBeenCalledTimes(1);
    expect(onlineManager.isOnline()).toBe(true);
  });

  it('exposes a current native proof source without remounting children on an offline ABA', async () => {
    const fake = createFakeConnectivityPort();
    const observed: { proof?: NativeConnectionProof } = {};
    const unavailable = () => null;
    const noSubscribe = () => () => undefined;
    function ProofConsumer() {
      const proof = useNativeConnectionProof();
      const generation = useSyncExternalStore(
        proof?.subscribe ?? noSubscribe,
        proof?.getSnapshot ?? unavailable,
        unavailable
      );
      useEffect(() => {
        if (proof) observed.proof = proof;
      }, [proof]);
      return (
        <Text>{generation === null ? 'native proof absent' : 'native proof ' + generation}</Text>
      );
    }
    const view = await render(
      <QueryProvider connectivity={fake.port}>
        <ProofConsumer />
      </QueryProvider>
    );
    expect(screen.queryByText(/native proof /)).toBeNull();
    fake.resolveRead(ONLINE);
    await settle();
    const source = observed.proof!;
    const first = source.getSnapshot()!;
    expect(first).not.toBeNull();
    expect(screen.getByText('native proof ' + first)).toBeOnTheScreen();
    await act(async () => {
      fake.emit(OFFLINE);
      expect(source.getSnapshot()).toBeNull();
      fake.emit(ONLINE);
      expect(source.getSnapshot()).not.toBe(first);
    });
    const next = source.getSnapshot()!;
    expect(next).toBeGreaterThan(first);
    expect(observed.proof).toBe(source);
    expect(screen.getByText('native proof ' + next)).toBeOnTheScreen();
    await view.unmount();
    expect(source.getSnapshot()).toBeNull();
  });

  it('does not infer a native proof from default onlineManager when no port was provided', async () => {
    function NoProof() {
      return (
        <Text>{useNativeConnectionProof() === null ? 'no native proof' : 'unexpected proof'}</Text>
      );
    }
    await render(
      <QueryProvider>
        <NoProof />
      </QueryProvider>
    );
    expect(screen.getByText('no native proof')).toBeOnTheScreen();
  });

  it('stays closed while offline and opens when the network returns', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );

    fake.resolveRead(OFFLINE);
    await settle();
    expect(mounts).not.toHaveBeenCalled();
    await act(async () => fake.emit({ isConnected: null }));
    expect(mounts).not.toHaveBeenCalled();

    await act(async () => fake.emit(ONLINE));
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('does not mount children for connected but unproven first-party reachability or initially inactive AppState', async () => {
    setInitialAppState('inactive');
    const appState = captureAppState();
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );
    expect(fake.port.fetch).not.toHaveBeenCalled();
    expect(mounts).not.toHaveBeenCalled();
    await act(async () => appState.send('active'));
    fake.resolveRead({ isConnected: true, isServiceReachable: null });
    await settle();
    expect(mounts).not.toHaveBeenCalled();
    expect(onlineManager.isOnline()).toBe(false);
    await act(async () => fake.emit(ONLINE));
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('stays closed when the read fails and opens after Try again succeeds', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );

    fake.rejectRead();
    await settle();
    expect(mounts).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Try again'));
    expect(fake.port.fetch).toHaveBeenCalledTimes(2);
    fake.resolveRead(ONLINE);
    await settle();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('shows a supplied fallback instead of the default screen', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port} connectivityFallback={<Text>custom wait</Text>}>
        <PrivateChild />
      </QueryProvider>
    );

    expect(screen.getByText('custom wait')).toBeOnTheScreen();
    expect(screen.queryByText(/Waiting for a connection/)).toBeNull();
  });

  it('answers late: an offline event that overtakes the first read keeps the app closed', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );

    await act(async () => fake.emit(OFFLINE));
    fake.resolveRead(ONLINE);
    await settle();

    expect(mounts).not.toHaveBeenCalled();
    expect(onlineManager.isOnline()).toBe(false);
  });

  it('only gates startup: later outages leave the tree mounted and reach it through onlineManager', async () => {
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );
    fake.resolveRead(ONLINE);
    await settle();

    await act(async () => fake.emit(OFFLINE));
    expect(onlineManager.isOnline()).toBe(false);
    expect(screen.getByText('private area')).toBeOnTheScreen();
    await act(async () => fake.emit(ONLINE));
    expect(onlineManager.isOnline()).toBe(true);
    expect(mounts).toHaveBeenCalledTimes(1);
    expect(unmounts).not.toHaveBeenCalled();
  });

  it('invalidates on background and re-reads on foreground without closing the opened app', async () => {
    const appState = captureAppState();
    const fake = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );
    // A link event opens the tree while the initial forced read remains genuinely pending.
    await act(async () => fake.emit(ONLINE));
    expect(fake.pendingReads).toHaveLength(1);

    await act(async () => appState.send('background'));
    expect(onlineManager.isOnline()).toBe(false);
    expect(screen.getByText('private area')).toBeOnTheScreen();

    await act(async () => appState.send('active'));
    expect(fake.port.fetch).toHaveBeenCalledTimes(2);
    expect(onlineManager.isOnline()).toBe(false);
    fake.resolveRead(ONLINE, 0);
    await settle();
    expect(onlineManager.isOnline()).toBe(false);
    fake.resolveRead(ONLINE, 1);
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('removes every listener on unmount and ignores events and reads that arrive afterwards', async () => {
    const appState = captureAppState();
    const setOnline = jest.spyOn(onlineManager, 'setOnline');
    const fake = createFakeConnectivityPort();
    const view = await render(
      <QueryProvider connectivity={fake.port}>
        <PrivateChild />
      </QueryProvider>
    );
    // A link event opens the tree while the initial forced read remains genuinely pending.
    await act(async () => fake.emit(ONLINE));
    expect(fake.pendingReads).toHaveLength(1);
    expect(appState.listenerCount()).toBe(2);

    await view.unmount();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(appState.remove).toHaveBeenCalledTimes(2);
    expect(onlineManager.isOnline()).toBe(true);

    setOnline.mockClear();
    await act(async () => {
      fake.emitToAll(OFFLINE);
      appState.send('background');
      appState.send('active');
    });
    fake.resolveRead(OFFLINE);
    await settle();

    expect(setOnline).not.toHaveBeenCalled();
    expect(onlineManager.isOnline()).toBe(true);
  });

  it('survives overlapping mounts: unmounting one provider leaves the other tracking the network', async () => {
    const first = createFakeConnectivityPort();
    const second = createFakeConnectivityPort();
    const firstView = await render(
      <QueryProvider connectivity={first.port}>
        <PrivateChild />
      </QueryProvider>
    );
    first.resolveRead(ONLINE);
    await settle();
    const secondView = await render(
      <QueryProvider connectivity={second.port}>
        <Text>second tree</Text>
      </QueryProvider>
    );
    second.resolveRead(ONLINE);
    await settle();

    await secondView.unmount();
    expect(second.unsubscribe).toHaveBeenCalledTimes(1);
    expect(first.unsubscribe).toHaveBeenCalledTimes(1);
    expect(first.port.subscribe).toHaveBeenCalledTimes(2);
    expect(onlineManager.isOnline()).toBe(false);
    await act(async () => first.emitToSubscription(0, ONLINE));
    expect(onlineManager.isOnline()).toBe(false);
    first.resolveRead(ONLINE);
    await settle();
    expect(onlineManager.isOnline()).toBe(true);
    await act(async () => first.emit(OFFLINE));
    expect(onlineManager.isOnline()).toBe(false);

    await firstView.unmount();
    expect(onlineManager.isOnline()).toBe(true);
  });

  it('gives each remount its own startup gate', async () => {
    const first = createFakeConnectivityPort();
    const firstView = await render(
      <QueryProvider connectivity={first.port}>
        <PrivateChild />
      </QueryProvider>
    );
    first.resolveRead(ONLINE);
    await settle();
    await firstView.unmount();
    mounts.mockClear();

    const second = createFakeConnectivityPort();
    await render(
      <QueryProvider connectivity={second.port}>
        <PrivateChild />
      </QueryProvider>
    );
    expect(mounts).not.toHaveBeenCalled();
    second.resolveRead(ONLINE);
    await settle();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it('does not replay a write made while offline once the connection returns', async () => {
    const fake = createFakeConnectivityPort();
    const send = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const probe: { mutate?: () => void } = {};

    // Fires a non-retried write on demand.
    function WriteProbe() {
      const mutation = useMutation({ mutationFn: send });
      useEffect(() => {
        probe.mutate = () => mutation.mutate(undefined);
      });
      return <Text>writer</Text>;
    }

    await render(
      <QueryProvider connectivity={fake.port}>
        <WriteProbe />
      </QueryProvider>
    );
    fake.resolveRead(ONLINE);
    await settle();
    await act(async () => fake.emit(OFFLINE));

    await act(async () => probe.mutate?.());
    expect(send).toHaveBeenCalledTimes(1);

    await act(async () => fake.emit(ONLINE));
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects late native source changes before mounting an offline mutation under the old default', async () => {
    const fake = createFakeConnectivityPort();
    const send = jest.fn().mockRejectedValue(new Error('offline'));
    const rendered = jest.fn();
    class SourceErrorBoundary extends Component<PropsWithChildren, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? <Text>source change rejected</Text> : this.props.children;
      }
    }
    function Writer() {
      const mutation = useMutation({ mutationFn: send });
      rendered();
      return <Text onPress={() => mutation.mutate(undefined)}>writer</Text>;
    }
    const view = await render(
      <SourceErrorBoundary>
        <QueryProvider>
          <PrivateChild />
        </QueryProvider>
      </SourceErrorBoundary>
    );
    await act(async () => onlineManager.setOnline(false));
    await view.rerender(
      <SourceErrorBoundary>
        <QueryProvider connectivity={fake.port}>
          <Writer />
        </QueryProvider>
      </SourceErrorBoundary>
    );
    // An implementation that accepts the late source will expose a writer after the first proof.
    // Attempt an offline press if exposed, then reconnect: the old default must never replay it.
    await act(async () => fake.emit(ONLINE));
    await act(async () => fake.emit(OFFLINE));
    const writer = screen.queryByText('writer');
    if (writer) await fireEvent.press(writer);
    expect(send).not.toHaveBeenCalled();
    await act(async () => fake.emit(ONLINE));
    await act(async () => onlineManager.setOnline(true));
    await settle();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText('source change rejected')).toBeOnTheScreen();
    expect(fake.port.subscribe).not.toHaveBeenCalled();
    expect(rendered).not.toHaveBeenCalled();
  });

  it('builds mutations that never wait for the network', () => {
    expect(createQueryClient(true).getDefaultOptions().mutations).toEqual({
      networkMode: 'always',
      retry: false,
    });
  });

  describe('platforms and defaults', () => {
    it('leaves web untouched: browser network defaults, no source read or app state listener', async () => {
      jest.replaceProperty(Platform, 'OS', 'web');
      // The React Native jest setup already mocks AppState, so earlier tests' calls are cleared before counting.
      const addListener = jest.spyOn(AppState, 'addEventListener').mockClear();
      const setOnline = jest.spyOn(onlineManager, 'setOnline');
      const fake = createFakeConnectivityPort();

      await render(
        <QueryProvider connectivity={fake.port}>
          <PrivateChild />
        </QueryProvider>
      );

      expect(screen.getByText('private area')).toBeOnTheScreen();
      expect(fake.port.fetch).not.toHaveBeenCalled();
      expect(fake.port.subscribe).not.toHaveBeenCalled();
      expect(addListener).not.toHaveBeenCalled();
      expect(setOnline).not.toHaveBeenCalled();
      expect(createQueryClient(true).getDefaultOptions().mutations).toEqual({ retry: false });
    });

    it('behaves as before on native when no source is injected', async () => {
      const setOnline = jest.spyOn(onlineManager, 'setOnline');

      await render(
        <QueryProvider>
          <PrivateChild />
        </QueryProvider>
      );

      expect(screen.getByText('private area')).toBeOnTheScreen();
      expect(setOnline).not.toHaveBeenCalled();
    });
  });
});
