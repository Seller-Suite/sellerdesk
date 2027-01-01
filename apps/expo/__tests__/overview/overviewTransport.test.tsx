import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import {
  notifyManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useLayoutEffect, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import OverviewRoute from '@/app/(workspace)/home';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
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
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (callback: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(callback, [callback]),
}));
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

afterEach(() => {
  platformOs.restore();
  fetchMock.mockRestore();
});

beforeEach(() => {
  platformOs = jest.replaceProperty(Platform, 'OS', 'web');
  jest.clearAllMocks();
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
  function pair(readinessMemberId: string) {
    const readReceiptHealth = jest.fn(async () => buildHealth());
    const getSessionUser = jest.fn(async (headers: Headers) =>
      headers.get('Cookie') === 'session=TEST-ONLY-browser'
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

  it('does not display any readiness when the actual route resolves the account to another member', async () => {
    const backend = pair(OVERVIEW_OTHER_WORKSPACE_ID);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(backend.readReceiptHealth).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(requests.map(({ url }) => url)).toEqual([CAPABILITIES_URL, READINESS_URL]);
  });
});
