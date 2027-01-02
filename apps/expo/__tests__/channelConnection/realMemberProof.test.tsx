import {
  ApiClientProvider,
  createActorBoundReceiptHealthClient,
  createApiClient,
  type ApiAuthOptions,
} from '@repo/api-client';
import {
  READINESS_CHECK_KEYS,
  WorkspaceRole,
  type Permission,
  type ReceiptHealth,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, type PropsWithChildren } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import { ChannelConnectionHost } from '@/channelConnection/channelConnectionHost';
import { ReceiptHealthClientProvider } from '@/channelConnection/receiptHealthClientContext';
import ChannelsRoute from '@/app/(workspace)/channels';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { blurRoute, focusRoute, resetRouterMock } from '../utils/customerRouterMock';
import { createMemoryStorage } from '../utils/shellTestProviders';

// Unlike the host suite, nothing about the member proof is mocked: the real capability reader, the real workspace
// selection provider and the real session-atom and client binding decide whether the readiness read may start.
const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const OTHER_WORKSPACE = 'd1d1d1d1-1111-4111-8111-111111111111';
const USER = 'user-seller-1';
const MEMBER = '8dbbc3a4-939c-4043-874e-15ef064131e0';
const NOW = '2026-12-30T10:00:00.000Z';
const NO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};
const WORKSPACE_ITEM = {
  id: WORKSPACE,
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['channels.manage', 'inbox.read'] as Permission[],
};
const mockSession = {
  data: { user: { id: USER }, session: { id: 'synthetic-session', userId: USER } },
  isPending: false,
  isRefetching: false,
  error: null,
};

jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
let mockMonitor: ConnectivityMonitor | undefined;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));
let mockRetainedRefresh: (() => unknown) | undefined;
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress: () => unknown }) => {
      if (props.label === 'Refresh') mockRetainedRefresh = props.onPress;
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));
// Browser connection proof driven by the test's online state; the node environment has no `navigator`.
jest.mock('@/inboxSetup/useIsOnline', () => {
  const actual = jest.requireActual('@/inboxSetup/useIsOnline');
  const { onlineManager: manager } = jest.requireActual('@tanstack/react-query');
  const { useState, useSyncExternalStore } = jest.requireActual('react');
  const create = () => actual.createBrowserConnectionStore(() => manager.isOnline());
  return {
    ...actual,
    isBrowserOnline: () => manager.isOnline(),
    createBrowserConnectionStore: create,
    useBrowserConnection: () => {
      const [store] = useState(create);
      const snapshot = useSyncExternalStore(
        (listener: () => void) => {
          const detachStore = store.subscribe(listener);
          const detachOnline = manager.subscribe(store.onChange);
          return () => {
            detachStore();
            detachOnline();
          };
        },
        store.snapshot,
        store.snapshot
      );
      return { ...snapshot, isCurrent: store.isCurrent };
    },
  };
});

// A valid synthetic snapshot: counts and closed states only, Meta unverified.
function health(workspaceId = WORKSPACE): ReceiptHealth {
  return {
    workspaceId,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 6, failed: 0, dead: 0 },
      byEventType: { inbound_message: 3, echo_message: 1, message_status: 2 },
      bySource: { whatsapp: 4, instagram: 2 },
      failedByError: NO_CODES,
      deadByError: NO_CODES,
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: null,
    },
    recentDead: [],
    channels: {
      total: 0,
      byStatus: {
        connecting: 0,
        connected: 0,
        reauthorization_required: 0,
        disconnected: 0,
        error: 0,
      },
    },
    checks: READINESS_CHECK_KEYS.map((key) => ({
      key,
      state: key === 'providerPermissions' || key === 'appReview' ? 'not_checked' : 'ok',
    })),
  };
}

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
const paths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
const globalWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window;
const platformBefore = Platform.OS;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const appStateListeners = new Set<(state: AppStateStatus) => void>();
let publishNetwork: (reading: ConnectivityReading) => void;
let nativeCookie: () => Promise<string> | string;

beforeEach(() => {
  jest.clearAllMocks();
  resetRouterMock();
  mockMonitor = undefined;
  mockRetainedRefresh = undefined;
  nativeCookie = async () => 'session=synthetic';
  appStateListeners.clear();
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    const callback = listener as (state: AppStateStatus) => void;
    appStateListeners.add(callback);
    return {
      remove: () => {
        appStateListeners.delete(callback);
      },
    };
  });
  mockSession.isRefetching = false;
  onlineManager.setOnline(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  if (globalWindow) {
    globalWindow.addEventListener = jest.fn();
    globalWindow.removeEventListener = jest.fn();
  }
  fetchMock.mockImplementation(async (input) => {
    const { pathname } = new URL(String(input));
    const workspaceId = pathname.split('/')[3]!;
    if (pathname.endsWith('/write-capabilities')) {
      return Response.json({
        workspaceId,
        memberId: MEMBER,
        permissions: WORKSPACE_ITEM.permissions,
        currency: 'INR',
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    }
    if (pathname.endsWith('/inbox/setup/actor-bound')) {
      return Response.json({ memberId: MEMBER, health: health(workspaceId) });
    }
    return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
  });
});
afterEach(() => {
  mockMonitor?.stop();
  mockMonitor = undefined;
  appStateListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
  jest.restoreAllMocks();
});
afterAll(() =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => platformBefore })
);

// Mounts the host under the canonical root bindings, or under a standalone provider with no selection host.
function mount({
  withSelectionHost,
  twoWorkspaces = false,
}: {
  withSelectionHost: boolean;
  twoWorkspaces?: boolean;
}) {
  const auth: ApiAuthOptions | undefined =
    Platform.OS === 'web'
      ? undefined
      : { usesBrowserCookies: false, getCookie: () => 'session=synthetic-root' };
  const client = createApiClient('http://api.test', { fetch: fetchMock, auth });
  const receiptClient = createActorBoundReceiptHealthClient('http://api.test', {
    fetch: fetchMock,
    auth: auth ? { usesBrowserCookies: false, getCookie: () => nativeCookie() } : undefined,
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { storage } = createMemoryStorage();
  let rootCurrent = true;
  let rootProof: RootSessionProof = {
    authority: { kind: 'signed-in', userId: USER, sessionId: mockSession.data.session.id },
    access: { canUseWorkspace: true, canUseAdmin: false, canUseAuth: false },
    epoch: 1,
    identityEpoch: 1,
  };
  let choose: ((id: string) => void) | undefined;
  function CaptureSelection() {
    const { selectWorkspace } = useWorkspaceContext();
    useLayoutEffect(() => {
      choose = selectWorkspace;
      return () => {
        if (choose === selectWorkspace) choose = undefined;
      };
    }, [selectWorkspace]);
    return null;
  }
  const workspaces = twoWorkspaces
    ? [WORKSPACE_ITEM, { ...WORKSPACE_ITEM, id: OTHER_WORKSPACE, name: 'Globex' }]
    : [WORKSPACE_ITEM];
  function Wrapper({ children }: PropsWithChildren) {
    const provider = (
      <WorkspaceProvider storage={storage} userId={USER} workspaces={workspaces}>
        <CaptureSelection />
        {children}
      </WorkspaceProvider>
    );
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={client}>
            <ReceiptHealthClientProvider client={receiptClient}>
              <RootSessionDispatchProvider
                proof={rootProof}
                isCurrent={(proof) => rootCurrent && proof === rootProof}
              >
                {withSelectionHost ? (
                  <WorkspaceSelectionHostProvider
                    client={client}
                    isSettled
                    sessionId={mockSession.data.session.id}
                  >
                    {provider}
                  </WorkspaceSelectionHostProvider>
                ) : (
                  provider
                )}
              </RootSessionDispatchProvider>
            </ReceiptHealthClientProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    );
  }
  return {
    Wrapper,
    queryClient,
    selectWorkspace: (id: string) => choose?.(id),
    retireRoot: () => {
      rootCurrent = false;
    },
    setRootPending(pending: boolean) {
      mockSession.isRefetching = pending;
      rootCurrent = !pending;
      if (!pending) rootProof = { ...rootProof, epoch: rootProof.epoch + 1 };
    },
  };
}

describe('ChannelConnectionHost with the real member proof', () => {
  it('reads the member proof, then the actor-bound readiness, under the canonical root bindings', async () => {
    const { Wrapper, queryClient } = mount({ withSelectionHost: true });
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(await screen.findByText('Local checks passed', {}, { timeout: 5000 })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Show receipt breakdown' }));
    expect(screen.getByLabelText('By source, WhatsApp: 4')).toBeOnTheScreen();
    expect(screen.getByLabelText('By source, Instagram: 2')).toBeOnTheScreen();
    expect(screen.getByLabelText('By event type, Delivery update: 2')).toBeOnTheScreen();
    expect(paths().filter((path) => path.endsWith('/write-capabilities'))).toHaveLength(1);
    expect(paths().filter((path) => path.endsWith('/inbox/setup/actor-bound'))).toHaveLength(1);
    expect(paths().some((path) => path.includes('/channels/'))).toBe(false);
    queryClient.clear();
  });

  it('does not decode an old private response when the exact root proof retires before React renders', async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const responder = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).endsWith('/inbox/setup/actor-bound') ? delayed : responder(input, init)
    );
    const response = Response.json({ memberId: MEMBER, health: health() });
    const decode = jest.spyOn(response, 'json');
    const { Wrapper, queryClient, retireRoot } = mount({ withSelectionHost: true });
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await waitFor(() => expect(paths().some((path) => path.endsWith('/actor-bound'))).toBe(true));
    retireRoot();
    await act(async () => {
      finish(response);
      await delayed;
    });
    // Root retirement may cancel and purge this private query instead of leaving an
    // error entry. Both are safe; a successful or still-pending private snapshot is not.
    await waitFor(() => {
      const readinessQueries = queryClient
        .getQueryCache()
        .getAll()
        .filter((query) => query.queryKey[0] === 'inbox' && query.queryKey[1] === 'setup');
      expect(
        readinessQueries.every(
          (query) =>
            query.state.fetchStatus === 'idle' &&
            query.state.status !== 'success' &&
            query.state.data === undefined
        )
      ).toBe(true);
    });
    expect(decode).not.toHaveBeenCalled();
    expect(paths().filter((path) => path.endsWith('/actor-bound'))).toHaveLength(1);
    expect(screen.queryByText('Local checks passed')).toBeNull();
    queryClient.clear();
  });

  it('retains a concrete old health refusal through same-identity root retirement and recovery', async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const responder = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).endsWith('/inbox/setup/actor-bound') ? delayed : responder(input, init)
    );
    const refusal = Response.json(
      { error: { code: 'private-canary', message: 'private-canary' } },
      { status: 403 }
    );
    const decode = jest.spyOn(refusal, 'json');
    const { Wrapper, queryClient, setRootPending } = mount({ withSelectionHost: true });
    const view = await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(paths().filter((path) => path.endsWith('/actor-bound'))).toHaveLength(1)
    );
    setRootPending(true);
    await view.rerender(<ChannelConnectionHost />);
    expect(screen.getByTestId('channel-connection-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    await act(async () => {
      finish(refusal);
      await delayed;
    });
    setRootPending(false);
    await view.rerender(<ChannelConnectionHost />);
    expect(await screen.findByTestId('channel-connection-no-access')).toBeOnTheScreen();
    expect(screen.queryByText('Local checks passed')).toBeNull();
    expect(paths().filter((path) => path.endsWith('/actor-bound'))).toHaveLength(1);
    expect(decode).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it('never reads readiness, and never says it is ready, without the canonical selection host', async () => {
    const { Wrapper, queryClient } = mount({ withSelectionHost: false });
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.getByTestId('channel-connection')).toBeOnTheScreen());
    // The private proof refuses a standalone provider, so the host has no authority and reads nothing private.
    expect(screen.queryByText('Local checks passed')).toBeNull();
    expect(paths().some((path) => path.endsWith('/inbox/setup/actor-bound'))).toBe(false);
    queryClient.clear();
  });
});

const readinessCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/inbox/setup/actor-bound'));
async function native(os: 'ios' | 'android') {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
  mockMonitor = createConnectivityMonitor({
    fetch: () => Promise.resolve({ isConnected: true, isServiceReachable: true }),
    subscribe(listener) {
      publishNetwork = listener;
      return () => undefined;
    },
  });
  mockMonitor.start('active');
  await waitFor(() => expect(mockMonitor?.proof.getSnapshot()).not.toBeNull());
}
function publishAppState(state: AppStateStatus) {
  AppState.currentState = state;
  appStateListeners.forEach((listener) => listener(state));
}

it.each(['ios', 'android'] as const)(
  'mounts the actual Channel route with native actor-bound aggregate readiness on %s',
  async (os) => {
    await native(os);
    const { Wrapper, queryClient } = mount({ withSelectionHost: true });
    await render(<ChannelsRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(/Meta is not verified/);
    expect(screen.queryByTestId('channel-synthetic-slots')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Connect/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Show receipt breakdown' }));
    expect(screen.getByLabelText('By source, WhatsApp: 4')).toBeOnTheScreen();
    expect(
      screen.getByLabelText('Retrying by recorded reason, Processing lease expired: 0')
    ).toBeOnTheScreen();
    expect(readinessCalls()).toHaveLength(1);
    const [url, init] = readinessCalls()[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/inbox/setup/actor-bound`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(new Headers(init?.headers).get('Cookie')).toBe('session=synthetic');
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER });
    expect(paths()).toEqual([
      `/api/workspaces/${WORKSPACE}/write-capabilities`,
      `/api/workspaces/${WORKSPACE}/inbox/setup/actor-bound`,
    ]);
    queryClient.clear();
  }
);

it('preserves the closed native baseline with no physical proof, despite default online state', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
  const { Wrapper, queryClient } = mount({ withSelectionHost: true });
  await render(<ChannelsRoute />, { wrapper: Wrapper });
  expect(screen.getByTestId('channel-connection-unsupported-platform')).toBeOnTheScreen();
  expect(screen.queryByText('Local checks passed')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  queryClient.clear();
});

it('shows no native readiness or capability when actual foreground is unknown despite a positive monitor', async () => {
  await native('ios');
  publishAppState('inactive');
  const { Wrapper, queryClient } = mount({ withSelectionHost: true });
  await render(<ChannelsRoute />, { wrapper: Wrapper });
  expect(screen.getByTestId('channel-connection-unsupported-platform')).toBeOnTheScreen();
  expect(screen.queryByText('Local checks passed')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  queryClient.clear();
});

it('does not enable an injected synthetic setup renderer on a positively proven native read opening', async () => {
  await native('android');
  const { Wrapper, queryClient } = mount({ withSelectionHost: true });
  const synthetic = jest.fn(() => null);
  await render(<ChannelConnectionHost synthetic={{ whatsapp: synthetic }} />, { wrapper: Wrapper });
  expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
  expect(synthetic).not.toHaveBeenCalled();
  expect(screen.queryByTestId('channel-synthetic-slots')).toBeNull();
  expect(paths()).toEqual([
    `/api/workspaces/${WORKSPACE}/write-capabilities`,
    `/api/workspaces/${WORKSPACE}/inbox/setup/actor-bound`,
  ]);
  queryClient.clear();
});

it('holds a genuine late native refusal across the same identity connection gap without decoding its body', async () => {
  await native('android');
  let finish!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const responder = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) =>
    String(input).endsWith('/inbox/setup/actor-bound') ? held : responder(input, init)
  );
  const { Wrapper, queryClient } = mount({ withSelectionHost: true });
  await render(<ChannelsRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(readinessCalls()).toHaveLength(1));
  await act(async () => publishNetwork({ isConnected: false, isServiceReachable: false }));
  const reply = Response.json(
    { error: { code: 'forbidden', message: 'synthetic old refusal' } },
    { status: 403 }
  );
  const decode = jest.spyOn(reply, 'json');
  await act(async () => {
    finish(reply);
    await held;
  });
  await act(async () => publishNetwork({ isConnected: true, isServiceReachable: true }));
  expect(await screen.findByTestId('channel-connection-no-access')).toBeOnTheScreen();
  expect(screen.queryByText('Local checks passed')).toBeNull();
  expect(readinessCalls()).toHaveLength(1);
  expect(decode).not.toHaveBeenCalled();
  queryClient.clear();
});

it('retires a native held readiness credential and old refresh across physical offline and recovery', async () => {
  await native('android');
  const { Wrapper, queryClient } = mount({ withSelectionHost: true });
  await render(<ChannelsRoute />, { wrapper: Wrapper });
  await screen.findByText('Local checks passed');
  await fireEvent.press(screen.getByRole('button', { name: 'Show receipt breakdown' }));
  expect(screen.getByLabelText('By source, WhatsApp: 4')).toBeOnTheScreen();
  const old = mockRetainedRefresh;
  expect(old).toBeDefined();
  let release!: (cookie: string) => void;
  nativeCookie = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
  await act(async () => {
    publishNetwork({ isConnected: false, isServiceReachable: false });
    release('session=retired');
    old!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.queryByText('Local checks passed')).toBeNull();
  expect(screen.queryByTestId('receipt-breakdown')).toBeNull();
  expect(readinessCalls()).toHaveLength(1);
  nativeCookie = async () => 'session=fresh';
  await act(async () => publishNetwork({ isConnected: true, isServiceReachable: true }));
  await screen.findByText('Local checks passed');
  expect(screen.getByRole('button', { name: 'Show receipt breakdown' })).toBeOnTheScreen();
  expect(screen.queryByTestId('receipt-breakdown-details')).toBeNull();
  await act(async () => old!());
  expect(readinessCalls()).toHaveLength(2);
  expect(
    readinessCalls().every(
      ([, init]) => new Headers(init?.headers).get('Cookie') !== 'session=retired'
    )
  ).toBe(true);
  queryClient.clear();
});

it.each(['focus', 'foreground'] as const)(
  'retires a native held credential during a batched %s ABA',
  async (kind) => {
    await native('ios');
    const { Wrapper, queryClient } = mount({ withSelectionHost: true });
    await render(<ChannelsRoute />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    const old = mockRetainedRefresh;
    let release!: (cookie: string) => void;
    nativeCookie = () =>
      new Promise<string>((resolve) => {
        release = resolve;
      });
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(release).toBeDefined());
    await act(async () => {
      if (kind === 'focus') {
        blurRoute();
        focusRoute();
      } else {
        publishAppState('background');
        publishAppState('active');
      }
      nativeCookie = async () => 'session=fresh';
      release('session=retired');
      old?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    await screen.findByText('Local checks passed');
    await waitFor(() => expect(readinessCalls()).toHaveLength(2));
    await act(async () => old?.());
    expect(readinessCalls()).toHaveLength(2);
    expect(
      readinessCalls().every(
        ([, init]) => new Headers(init?.headers).get('Cookie') !== 'session=retired'
      )
    ).toBe(true);
    queryClient.clear();
  }
);

it('cannot apply a late real refusal from workspace A to a newly committed A visit after B', async () => {
  let release!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const responder = fetchMock.getMockImplementation()!;
  let first = true;
  fetchMock.mockImplementation((input, init) => {
    if (first && String(input).endsWith('/inbox/setup/actor-bound')) {
      first = false;
      return held;
    }
    return responder(input, init);
  });
  const { Wrapper, queryClient, selectWorkspace } = mount({
    withSelectionHost: true,
    twoWorkspaces: true,
  });
  await render(<ChannelsRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(readinessCalls()).toHaveLength(1));
  await act(async () => selectWorkspace(OTHER_WORKSPACE));
  await screen.findByText('Local checks passed');
  await waitFor(() => expect(readinessCalls()).toHaveLength(2));
  await act(async () => selectWorkspace(WORKSPACE));
  await waitFor(() => expect(readinessCalls()).toHaveLength(3));
  await screen.findByText('Local checks passed');
  const response = Response.json(
    { error: { code: 'forbidden', message: 'synthetic old refusal' } },
    { status: 403 }
  );
  const decode = jest.spyOn(response, 'json');
  await act(async () => {
    release(response);
    await held;
  });
  expect(screen.getByText('Local checks passed')).toBeOnTheScreen();
  expect(screen.queryByTestId('channel-connection-no-access')).toBeNull();
  expect(decode).not.toHaveBeenCalled();
  expect(readinessCalls()).toHaveLength(3);
  queryClient.clear();
});
