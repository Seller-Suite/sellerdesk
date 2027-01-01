import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import {
  notifyManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useLayoutEffect, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

import OverviewRoute from '@/app/(workspace)/home';
import { createConnectivityMonitor } from '@/providers/connectivity';
import type { ConnectivityMonitor, ConnectivityReading } from '@/providers/types';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { blurRoute, focusRoute, resetRouterMock, routerPush } from '../utils/customerRouterMock';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { createApp } from '../../../api/src/app';
import { createActorBoundReceiptHealthRoutes } from '../../../api/src/modules/inbox/readiness/actorBoundRoutes';
import { OVERVIEW_ACTOR_BOUND_READINESS_MOUNTED } from '@/overview/constants';

import {
  AGENT_PERMISSIONS,
  OVERVIEW_OTHER_WORKSPACE_ID,
  OVERVIEW_WORKSPACE_ID,
  OVERVIEW_MEMBER_ID,
  buildCapabilities,
  buildHealth,
  buildSelectedWorkspace,
} from '../utils/overviewFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const OVERVIEW_USER_ID = '33333333-3333-4333-8333-333333333333';
let mockWorkspace: ReturnType<typeof buildSelectedWorkspace>;
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
let rootFixture: ReturnType<typeof createRootSessionProofFixture>;
let apiClient: ReturnType<typeof createApiClient>;
const mockSession = () => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: {
    user: {
      id: OVERVIEW_USER_ID,
      name: 'TEST-ONLY Asha',
      email: 'asha@example.test',
      emailVerified: true,
    },
    session: { id: 'session-1', userId: OVERVIEW_USER_ID },
  },
});
jest.mock('expo-router', () => jest.requireActual('../utils/customerRouterMock').expoRouterModule);
let mockMonitor: ConnectivityMonitor | undefined;
let mockGetCookie: () => Promise<string> | string;
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockMonitor?.proof ?? null,
}));
const mockButtons: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; accessibilityLabel?: string; onPress: () => unknown }) => {
      (mockButtons[props.accessibilityLabel ?? props.label] ??= []).push(props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: true,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    $store: { atoms: { session: { get: () => mockSession(), listen: () => () => undefined } } },
    signOut: jest.fn(),
    getCookie: () => mockGetCookie(),
    useSession: () => mockSession(),
  },
}));
jest.mock('@/lib/apiUrl', () => ({ resolveApiUrl: () => 'http://api.test' }));

const CAPABILITIES_URL = `http://api.test/api/workspaces/${OVERVIEW_WORKSPACE_ID}/write-capabilities`;
const READINESS_URL = `http://api.test/api/workspaces/${OVERVIEW_WORKSPACE_ID}/inbox/setup/actor-bound`;

type Reply = (init?: RequestInit) => Response | Promise<Response>;
let replies: Record<string, Reply>;
let requests: {
  url: string;
  method: string;
  cache: RequestCache | undefined;
  body?: BodyInit | null;
  cookie?: string | null;
}[];
let queryClient: QueryClient;

/** A synthetic server: answers by URL and records what the real typed client actually sent. */
const fakeFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : undefined;
  const url = request?.url ?? String(input);
  requests.push({
    url,
    method: request?.method ?? init?.method ?? 'GET',
    cache: init?.cache ?? request?.cache,
    body: init?.body,
    cookie: new Headers(init?.headers ?? request?.headers).get('Cookie'),
  });
  const reply = replies[url];
  if (!reply) throw new Error(`unexpected request ${url}`);
  return reply(init);
}) as unknown as typeof fetch;

/** The real typed client around the synthetic server, with the real query client. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => queryClient.clear(), []);
  useLayoutEffect(() => {
    mockSelection.commit(mockWorkspace.id, [...mockWorkspace.permissions].sort().join(','), {
      userId: OVERVIEW_USER_ID,
      sessionId: 'session-1',
      client: apiClient,
    });
  }, []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={apiClient}>
          <rootFixture.Wrapper>{children}</rootFixture.Wrapper>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** A response in the server's error envelope. */
function failure(status: number, code: string): Reply {
  return () => Response.json({ error: { code, message: 'TEST-ONLY message' } }, { status });
}

let platformOs: { restore: () => void };
let fetchMock: jest.SpyInstance;
const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState');
const physicalAppListeners = new Set<(state: AppStateStatus) => void>();
let publishNetwork: (reading: ConnectivityReading) => void;

afterEach(() => {
  mockMonitor?.stop();
  mockMonitor = undefined;
  physicalAppListeners.clear();
  if (originalAppState) Object.defineProperty(AppState, 'currentState', originalAppState);
  jest.mocked(AppState.addEventListener).mockRestore();
  platformOs.restore();
  fetchMock.mockRestore();
});

beforeEach(() => {
  platformOs = jest.replaceProperty(Platform, 'OS', 'web');
  jest.clearAllMocks();
  resetRouterMock();
  mockMonitor = undefined;
  mockGetCookie = async () => 'session=TEST-ONLY-native';
  physicalAppListeners.clear();
  for (const label of Object.keys(mockButtons)) delete mockButtons[label];
  Object.defineProperty(AppState, 'currentState', {
    value: 'active',
    configurable: true,
    writable: true,
  });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    const callback = listener as (state: AppStateStatus) => void;
    physicalAppListeners.add(callback);
    return {
      remove: () => {
        physicalAppListeners.delete(callback);
      },
    };
  });
  Object.defineProperty(
    globalThis.navigator ?? (globalThis.navigator = {} as Navigator),
    'onLine',
    { value: true, configurable: true }
  );
  onlineManager.setOnline(true);
  mockSelection = createWorkspaceSelectionProof();
  rootFixture = createRootSessionProofFixture(mockSession);
  apiClient = createApiClient('http://api.test', { fetch: fakeFetch });
  fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(fakeFetch);
  requests = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  Dimensions.set({
    window: { width: 1280, height: 900, scale: 1, fontScale: 1 },
    screen: { width: 1280, height: 900, scale: 1, fontScale: 1 },
  });
  mockWorkspace = buildSelectedWorkspace();
  replies = {
    [CAPABILITIES_URL]: () => Response.json(buildCapabilities()),
    [READINESS_URL]: () => Response.json({ memberId: OVERVIEW_MEMBER_ID, health: buildHealth() }),
  };
});

describe('Overview over the real typed client', () => {
  it('sends only the capability GET and strict actor-bound read POST for the selected business, uncached, and renders their answers', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(requests.map(({ url, method }) => `${method} ${url}`).sort()).toEqual(
      [`GET ${CAPABILITIES_URL}`, `POST ${READINESS_URL}`].sort()
    );
    expect(requests.every(({ cache }) => cache === 'no-store')).toBe(true);
    expect(JSON.parse(String(requests.find(({ url }) => url === READINESS_URL)?.body))).toEqual({
      expectedMemberId: OVERVIEW_MEMBER_ID,
    });
  });

  it('does not request readiness for a member who cannot manage channels', async () => {
    mockWorkspace = buildSelectedWorkspace({
      role: WorkspaceRole.AGENT,
      permissions: AGENT_PERMISSIONS,
    });
    replies[CAPABILITIES_URL] = () =>
      Response.json(
        buildCapabilities({
          permissions: [...AGENT_PERMISSIONS],
          canCreateProduct: false,
          canAdjustStock: false,
        })
      );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL]);
  });

  it('refuses an answer that names another business without showing it', async () => {
    replies[CAPABILITIES_URL] = () =>
      Response.json(buildCapabilities({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID }));
    replies[READINESS_URL] = () =>
      Response.json(buildHealth({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID }));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL]);
  });

  it('refuses a strict readiness answer for a different member after the capability receipt', async () => {
    replies[READINESS_URL] = () =>
      Response.json({ memberId: OVERVIEW_OTHER_WORKSPACE_ID, health: buildHealth() });
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL, READINESS_URL]);
  });

  it('rejects a body outside the contract rather than rendering it', async () => {
    replies[READINESS_URL] = () =>
      Response.json({
        memberId: OVERVIEW_MEMBER_ID,
        health: { ...buildHealth(), overall: 'ready' },
      });
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(
      await screen.findByRole('button', { name: 'Try again: Channel setup readiness' })
    ).toBeOnTheScreen();
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('shows the access-changed state for a real %s envelope', async (status, code) => {
    replies[CAPABILITIES_URL] = failure(status, code);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY Saree House')).toBeNull();
  });

  it('treats a server error as a retryable failure, and the retry sends the same GET again', async () => {
    let calls = 0;
    replies[CAPABILITIES_URL] = () =>
      ++calls === 1 ? failure(500, 'internal_error')() : Response.json(buildCapabilities());
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Try again: What is available now' })
    );
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(requests.filter(({ url }) => url === CAPABILITIES_URL)).toHaveLength(2);
  });
});

describe('Overview on a device without connectivity proof', () => {
  it.each(['ios', 'android'] as const)('sends no request at all on %s', async (os) => {
    platformOs.restore();
    platformOs = jest.replaceProperty(Platform, 'OS', os);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-native-unavailable')).toBeOnTheScreen();
    expect(requests).toEqual([]);
    expect(fakeFetch).not.toHaveBeenCalled();
  });
});

describe('Overview with the actual paired actor-bound API mount and literal read-only gate', () => {
  function pair(readinessMemberId: string, expectedCookie = 'session=TEST-ONLY-browser') {
    const readReceiptHealth = jest.fn(async () => buildHealth());
    const getSessionUser = jest.fn(async (headers: Headers) =>
      headers.get('Cookie') === expectedCookie
        ? { id: OVERVIEW_USER_ID, name: 'TEST-ONLY Asha', role: 'user' }
        : null
    );
    const findMembership = jest.fn(async (workspaceId: string, userId: string) =>
      workspaceId === OVERVIEW_WORKSPACE_ID && userId === OVERVIEW_USER_ID
        ? { memberId: readinessMemberId, role: WorkspaceRole.OWNER }
        : null
    );
    const actorBoundReceiptHealthRoutes = createActorBoundReceiptHealthRoutes({
      getSessionUser,
      findMembership,
      readReceiptHealth,
    });
    // Construct empty routers from the actual Hono route type instead of introducing another
    // runtime dependency into the Expo package. Only the paired receipt-health route is mounted.
    const Router =
      actorBoundReceiptHealthRoutes.constructor as new () => typeof actorBoundReceiptHealthRoutes;
    const app = createApp({
      corsOrigins: ['http://app.test'],
      authHandler: new Router() as never,
      inboxRoutes: new Router() as never,
      productRoutes: new Router() as never,
      workspaceRoutes: new Router() as never,
      actorBoundReceiptHealthRoutes,
    });
    replies[READINESS_URL] = (init) => {
      // The synthetic browser jar injects only this fixed test cookie when the real SDK
      // explicitly requests browser credentials. No external transport is reachable.
      const headers = new Headers(init?.headers);
      headers.set('Origin', 'http://app.test');
      if (init?.credentials === 'include') headers.set('Cookie', 'session=TEST-ONLY-browser');
      return app.request(READINESS_URL, { method: init?.method, headers, body: init?.body });
    };
    return { readReceiptHealth, getSessionUser, findMembership };
  }

  it('renders only the real server-attested read-only health for the exact member under the actual true gate', async () => {
    expect(OVERVIEW_ACTOR_BOUND_READINESS_MOUNTED).toBe(true);
    const backend = pair(OVERVIEW_MEMBER_ID);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(backend.readReceiptHealth).toHaveBeenCalledTimes(1);
    expect(backend.readReceiptHealth).toHaveBeenCalledWith({
      userId: OVERVIEW_USER_ID,
      workspaceId: OVERVIEW_WORKSPACE_ID,
      memberId: OVERVIEW_MEMBER_ID,
    });
    expect(requests.map(({ url, method }) => `${method} ${url}`).sort()).toEqual(
      [`GET ${CAPABILITIES_URL}`, `POST ${READINESS_URL}`].sort()
    );
    expect(requests.every(({ cache }) => cache === 'no-store')).toBe(true);
  });

  it('reads exact native actor-bound readiness through the real paired API mount without external transport', async () => {
    await native('android');
    const backend = pair(OVERVIEW_MEMBER_ID, 'session=TEST-ONLY-native');
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(backend.readReceiptHealth).toHaveBeenCalledTimes(1);
    expect(backend.readReceiptHealth).toHaveBeenCalledWith({
      userId: OVERVIEW_USER_ID,
      workspaceId: OVERVIEW_WORKSPACE_ID,
      memberId: OVERVIEW_MEMBER_ID,
    });
    expect(readinessCalls()[0]?.cookie).toBe('session=TEST-ONLY-native');
    expect(requests.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      [`GET ${CAPABILITIES_URL}`, `POST ${READINESS_URL}`].sort()
    );
  });

  it('does not display any readiness when the actual route resolves the account to another member', async () => {
    const backend = pair(OVERVIEW_OTHER_WORKSPACE_ID);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(backend.readReceiptHealth).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL, READINESS_URL]);
  });
});

const readinessCalls = () => requests.filter(({ url }) => url === READINESS_URL);
async function native(os: 'ios' | 'android') {
  platformOs.restore();
  platformOs = jest.replaceProperty(Platform, 'OS', os);
  apiClient = createApiClient('http://api.test', {
    fetch: fakeFetch,
    auth: { usesBrowserCookies: false, getCookie: () => 'session=TEST-ONLY-root' },
  });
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
  physicalAppListeners.forEach((listener) => listener(state));
}
function held<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

it.each(['ios', 'android'] as const)(
  'admits only existing read-only source panels and links on a proven native %s opening',
  async (os) => {
    await native(os);
    Dimensions.set({
      window: { width: 390, height: 900, scale: 1, fontScale: 1 },
      screen: { width: 390, height: 900, scale: 1, fontScale: 1 },
    });
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(screen.getByTestId('overview-attention')).toBeOnTheScreen();
    expect(screen.getByTestId('overview-layout-narrow')).toBeOnTheScreen();
    expect(screen.getByText(/not verified from here/)).toBeOnTheScreen();
    expect(screen.queryByText(/revenue|sales|conversion|growth/i)).toBeNull();
    expect(requests.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      [`GET ${CAPABILITIES_URL}`, `POST ${READINESS_URL}`].sort()
    );
    expect(readinessCalls()[0]).toMatchObject({
      cache: 'no-store',
      cookie: 'session=TEST-ONLY-native',
    });
    expect(JSON.parse(String(readinessCalls()[0]?.body))).toEqual({
      expectedMemberId: OVERVIEW_MEMBER_ID,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Open Orders' }));
    expect(routerPush).toHaveBeenCalledWith('/orders');
  }
);

it('never asks for native readiness without the existing channels.manage permission', async () => {
  await native('ios');
  mockWorkspace = buildSelectedWorkspace({
    role: WorkspaceRole.AGENT,
    permissions: AGENT_PERMISSIONS,
  });
  replies[CAPABILITIES_URL] = () =>
    Response.json(
      buildCapabilities({
        permissions: [...AGENT_PERMISSIONS],
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
  await render(<OverviewRoute />, { wrapper: Wrapper });
  expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Channels: 2')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open Business settings' })).toBeNull();
  expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL]);
});

it('has only the existing account cover with a positive native monitor but unknown actual foreground', async () => {
  await native('ios');
  publishAppState('inactive');
  await render(<OverviewRoute />, { wrapper: Wrapper });
  expect(await screen.findByTestId('overview-native-unavailable')).toBeOnTheScreen();
  expect(screen.queryByTestId('overview-workspace')).toBeNull();
  expect(screen.queryByTestId('overview-readiness')).toBeNull();
  expect(screen.queryByTestId('overview-shortcuts')).toBeNull();
  expect(requests).toEqual([]);
});

it.each(['focus', 'foreground', 'network'] as const)(
  'retires held native credentials and source navigation synchronously during a batched %s ABA',
  async (kind) => {
    await native('android');
    const oldCookie = held<string>();
    const cookieRead = jest.fn(() => oldCookie.promise);
    mockGetCookie = cookieRead;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: 'Open Orders' });
    await waitFor(() => expect(cookieRead).toHaveBeenCalledTimes(1));
    const old = mockButtons['Open Orders']?.at(-1);
    expect(old).toBeDefined();
    const before = readinessCalls().length;
    expect(before).toBe(0);
    await act(async () => {
      if (kind === 'focus') {
        blurRoute();
        focusRoute();
      } else if (kind === 'foreground') {
        publishAppState('background');
        publishAppState('active');
      } else {
        publishNetwork({ isConnected: false, isServiceReachable: false });
        publishNetwork({ isConnected: true, isServiceReachable: true });
      }
      old?.();
      mockGetCookie = async () => 'session=TEST-ONLY-fresh';
      oldCookie.release('session=TEST-ONLY-retired');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await screen.findByLabelText('Channels: 2');
    expect(readinessCalls()).toHaveLength(1);
    expect(readinessCalls()[0]?.cookie).toBe('session=TEST-ONLY-fresh');
    await act(async () => old?.());
    expect(routerPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Open Orders' }));
    expect(routerPush).toHaveBeenCalledWith('/orders');
  }
);

it('keeps a native same-visit actual late refusal through account-only offline cover and drops its body', async () => {
  await native('ios');
  const late = held<Response>();
  replies[READINESS_URL] = () => late.promise;
  await render(<OverviewRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(readinessCalls()).toHaveLength(1));
  await act(async () => publishNetwork({ isConnected: false, isServiceReachable: false }));
  expect(await screen.findByTestId('overview-native-unavailable')).toBeOnTheScreen();
  expect(screen.queryByTestId('overview-workspace')).toBeNull();
  expect(
    queryClient
      .getQueryCache()
      .getAll()
      .some((query) => query.queryKey[0] === 'workspace-overview')
  ).toBe(false);
  const reply = Response.json(
    { error: { code: 'forbidden', message: 'TEST-ONLY private old refusal' } },
    { status: 403 }
  );
  const decode = jest.spyOn(reply, 'json');
  await act(async () => {
    late.release(reply);
    await late.promise;
  });
  await act(async () => publishNetwork({ isConnected: true, isServiceReachable: true }));
  expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
  expect(screen.queryByTestId('overview-workspace')).toBeNull();
  expect(readinessCalls()).toHaveLength(1);
  expect(decode).not.toHaveBeenCalled();
});

it('a newly committed workspace visit A→B→A does not inherit an old native refusal', async () => {
  await native('ios');
  const late = held<Response>();
  let reads = 0;
  replies[READINESS_URL] = () =>
    ++reads === 1
      ? late.promise
      : Response.json({ memberId: OVERVIEW_MEMBER_ID, health: buildHealth() });
  await render(<OverviewRoute />, { wrapper: Wrapper });
  await waitFor(() => expect(readinessCalls()).toHaveLength(1));
  const fingerprint = [...mockWorkspace.permissions].sort().join(',');
  const actor = { userId: OVERVIEW_USER_ID, sessionId: 'session-1', client: apiClient };
  await act(async () => {
    mockSelection.retire();
    mockSelection.commit(OVERVIEW_OTHER_WORKSPACE_ID, fingerprint, actor);
    mockSelection.retire();
    mockSelection.commit(OVERVIEW_WORKSPACE_ID, fingerprint, actor);
  });
  await screen.findByLabelText('Channels: 2');
  expect(readinessCalls()).toHaveLength(2);
  const reply = Response.json(
    { error: { code: 'forbidden', message: 'TEST-ONLY private old refusal' } },
    { status: 403 }
  );
  const decode = jest.spyOn(reply, 'json');
  await act(async () => {
    late.release(reply);
    await late.promise;
  });
  expect(screen.getByLabelText('Channels: 2')).toBeOnTheScreen();
  expect(screen.queryByTestId('overview-refused')).toBeNull();
  expect(decode).not.toHaveBeenCalled();
  expect(readinessCalls()).toHaveLength(2);
});
