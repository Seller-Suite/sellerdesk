import {
  ApiClientProvider,
  ApiError,
  createActorBoundReceiptHealthClient,
  createApiClient,
} from '@repo/api-client';
import { READINESS_CHECK_KEYS, type Permission, type ReceiptHealth } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useMemo, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import { ChannelConnectionHost } from '@/channelConnection/channelConnectionHost';
import { ReceiptHealthClientProvider } from '@/channelConnection/receiptHealthClientContext';
import type { SyntheticChannelScope } from '@/channelConnection/types';
import { SyntheticWhatsAppLifecycle } from '@/connect/whatsapp/syntheticLifecycle';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const USER = 'TEST-ONLY-user';
const ATTEMPT = '27c192dc-2546-4504-a680-8773a763bfd4';
const ORIGIN = 'https://app.example.test';
const TICKET = 'T'.repeat(43);
const NOW = '2026-12-30T10:00:00.000Z';
const ADMIN: Permission[] = ['channels.manage', 'inbox.read'];
const NO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};

type MockWorkspace = { id: string; role: string; permissions: Permission[] };
let mockWorkspace: MockWorkspace | undefined;
let mockReady: boolean;
let mockPending: boolean;
let mockSession: string;
let mockCapabilityError: Error | undefined;
let mockCapabilityPending: boolean;
let mockCapabilityEnabled: boolean[];
let mockRefused: ((error: Error) => void) | undefined;
const mockRefresh = jest.fn();
let mockProofRevision = 0;

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => {
    const react = jest.requireActual('react');
    const client = jest.requireActual('@repo/api-client').useApiClient();
    const workspace = mockWorkspace;
    const sessionId = mockSession;
    const receipt = react.useMemo(
      () =>
        workspace && mockReady
          ? {
              workspaceId: workspace.id,
              permissionFingerprint: [...workspace.permissions].sort().join(','),
              authority: { client, userId: USER, sessionId },
            }
          : null,
      [client, workspace, sessionId, mockReady]
    );
    const selectionProof = react.useMemo(
      () => ({
        getSnapshot: () =>
          mockReady && mockWorkspace === workspace && mockSession === sessionId ? receipt : null,
        subscribe: () => () => undefined,
      }),
      [receipt, workspace, sessionId]
    );
    return { selectedWorkspace: workspace, isSelectionReady: mockReady, selectionProof };
  },
}));
jest.mock('@/auth/rootSessionDispatch', () => ({
  useRootSessionDispatch: () => {
    const react = jest.requireActual('react');
    const sessionId = mockSession;
    const proof = react.useMemo(
      () => ({
        authority: { kind: 'signed-in', userId: USER, sessionId },
        access: { canUseWorkspace: true },
      }),
      [sessionId]
    );
    return react.useMemo(
      () => ({
        proof,
        isCurrent: (candidate: unknown) =>
          candidate === proof && !mockPending && mockSession === sessionId,
      }),
      [proof, sessionId]
    );
  },
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    const { useLayoutEffect } = jest.requireActual('react');
    useLayoutEffect(callback, [callback]);
  },
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: mockPending,
      isRefetching: false,
      error: undefined,
      data: { user: { id: USER }, session: { id: mockSession, userId: USER } },
    }),
  },
}));
// The capability reader is the canonical member proof; its own tests cover the read. Here it is a scripted answer.
jest.mock('@/workspaces/hooks/useWorkspaceWriteCapabilities', () => ({
  useWorkspaceWriteCapabilities: ({
    enabled,
    onAccessRefused,
  }: {
    enabled: boolean;
    onAccessRefused: (error: Error) => void;
  }) => {
    const react = jest.requireActual('react');
    mockCapabilityEnabled.push(enabled);
    mockRefused = onAccessRefused;
    const proof = react.useMemo(
      () =>
        mockWorkspace && enabled && !mockCapabilityPending
          ? {
              workspaceId: mockWorkspace.id,
              memberId: MEMBER,
              permissions: mockWorkspace.permissions,
              currency: null,
              canCreateOrder: false,
              canCreateProduct: false,
              canAdjustStock: false,
            }
          : null,
      [enabled, mockWorkspace?.id, mockProofRevision, mockCapabilityPending]
    );
    const current = react.useRef(proof);
    current.current = proof;
    return {
      capability: mockCapabilityError ? null : proof,
      isCurrent: (candidate: unknown) => candidate !== null && candidate === current.current,
      error: mockCapabilityError,
      isPending: mockCapabilityPending,
      refresh: mockRefresh,
    };
  },
}));
// Browser connection proof driven by the test's online state; native has none.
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

// A valid synthetic snapshot for one workspace: counts and closed states only, Meta unverified.
function health(workspaceId = WORKSPACE): ReceiptHealth {
  return {
    workspaceId,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 0, failed: 0, dead: 0 },
      byEventType: { inbound_message: 0, echo_message: 0, message_status: 0 },
      bySource: { whatsapp: 0, instagram: 0 },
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
let queryClient: QueryClient;
let withReceiptClient = true;
const paths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);

function Wrapper({ children }: PropsWithChildren) {
  const transport = useMemo(() => createApiClient('http://api.test', { fetch: fetchMock }), []);
  const receiptClient = useMemo(
    () => createActorBoundReceiptHealthClient('http://api.test', { fetch: fetchMock }),
    []
  );
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={transport}>
          <ReceiptHealthClientProvider client={withReceiptClient ? receiptClient : null}>
            {children}
          </ReceiptHealthClientProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

// The jest-expo node environment has a bare window; give it the two listener hooks the browser connection store attaches.
const globalWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window;
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
const platformBefore = Platform.OS;
function setWidth(width: number) {
  const size = { width, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
}

beforeEach(() => {
  jest.clearAllMocks();
  onlineManager.setOnline(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  if (globalWindow) {
    globalWindow.addEventListener = jest.fn();
    globalWindow.removeEventListener = jest.fn();
  }
  setWidth(390);
  mockWorkspace = { id: WORKSPACE, role: 'admin', permissions: ADMIN };
  mockReady = true;
  mockPending = false;
  mockSession = 'TEST-ONLY-session';
  mockCapabilityError = undefined;
  mockCapabilityPending = false;
  mockCapabilityEnabled = [];
  mockRefused = undefined;
  mockProofRevision = 0;
  withReceiptClient = true;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/inbox/setup/actor-bound')) {
      return Response.json({ memberId: MEMBER, health: health(url.pathname.split('/')[3]) });
    }
    return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
  });
});
afterEach(() => {
  onlineManager.setOnline(true);
  queryClient.clear();
});
afterAll(() => {
  Dimensions.set({ window: windowBefore, screen: screenBefore });
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => platformBefore });
});

describe('ChannelConnectionHost readiness on the current web connection', () => {
  it('reads actor-bound readiness once for the settled channel manager and claims no connection or approval', async () => {
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(/Meta is not verified/);
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/inbox/setup/actor-bound`
    );
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(String(init?.body))).toEqual({ expectedMemberId: MEMBER });
    // Only that one read went out: no connect, no provider, no other path.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(paths().some((path) => path.includes('/channels/'))).toBe(false);
  });

  it('tells the truth per channel: connecting is not available yet and Messenger is not supported, with no Connect button', async () => {
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    for (const key of ['whatsapp', 'instagram']) {
      expect(screen.getByTestId(`channel-status-${key}`)).toHaveTextContent(
        /New connections are not available here yet\./
      );
    }
    expect(screen.getByTestId('channel-status-messenger')).toHaveTextContent(/Not supported yet\./);
    expect(screen.queryByRole('button', { name: /^Connect/ })).toBeNull();
    expect(screen.getByTestId('channel-approval-note')).toHaveTextContent(
      /never shown as approved/
    );
    // The readiness panel reports the workspace truthfully as disconnected; no card claims a connection.
    expect(screen.getByText('No channel is connected.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Connected$/)).toBeNull();
  });

  it('does not imply no existing connection when only aggregate counts attest readiness', async () => {
    const snapshot = health();
    snapshot.channels.total = 1;
    snapshot.channels.byStatus.connected = 1;
    fetchMock.mockResolvedValue(Response.json({ memberId: MEMBER, health: snapshot }));
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    expect(screen.getByTestId('channel-status-whatsapp')).not.toHaveTextContent(
      /Nothing has been connected/
    );
    expect(screen.getByTestId('channel-status-instagram')).not.toHaveTextContent(
      /Nothing has been connected/
    );
  });

  it('says readiness is unavailable and reads nothing when the root provides no actor-bound transport', async () => {
    withReceiptClient = false;
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(await screen.findByText('Setup readiness unavailable')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lays out the three channels side by side when wide and stacked when narrow', async () => {
    setWidth(1280);
    const view = await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    expect(screen.getByTestId('channel-status-cards').props.className).toContain('flex-row');
    setWidth(390);
    await view.rerender(<ChannelConnectionHost />);
    expect(screen.getByTestId('channel-status-cards').props.className).not.toContain('flex-row');
    expect(screen.getAllByTestId(/^channel-status-/)).toHaveLength(4);
  });
});

describe('ChannelConnectionHost refusals and unsupported states', () => {
  it.each([
    ['the session is pending', () => (mockPending = true)],
    ['the workspace selection has not settled', () => (mockReady = false)],
    ['no workspace is selected', () => (mockWorkspace = undefined)],
  ])('shows loading and reads nothing while %s', async (_label, hold) => {
    hold();
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(screen.getByTestId('channel-connection-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-status-cards')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockCapabilityEnabled.every((enabled) => enabled === false)).toBe(true);
  });

  it('shows no-access, no channels and no read for a member without channels.manage', async () => {
    mockWorkspace = { id: WORKSPACE, role: 'agent', permissions: ['inbox.read'] };
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(screen.getByTestId('channel-connection-no-access')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-status-cards')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockCapabilityEnabled.every((enabled) => enabled === false)).toBe(true);
  });

  it('is unsupported on a device: no proof of connectivity, so no proof read and no readiness read', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(screen.getByTestId('channel-connection-unsupported-platform')).toBeOnTheScreen();
    expect(screen.getByTestId('channel-status-cards')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mockCapabilityEnabled.every((enabled) => enabled === false)).toBe(true);
  });

  it('latches a refusal from the member proof for this identity, even after the error clears', async () => {
    const view = await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    await act(async () => mockRefused?.(new ApiError(403, 'forbidden', 'No')));
    expect(screen.getByTestId('channel-connection-no-access')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    mockCapabilityError = undefined;
    await view.rerender(<ChannelConnectionHost />);
    expect(screen.getByTestId('channel-connection-no-access')).toBeOnTheScreen();
    // A different session is a different identity and starts again.
    mockSession = 'TEST-ONLY-next-session';
    await view.rerender(<ChannelConnectionHost />);
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
  });

  it('latches a late actual readiness refusal through a same-identity selection gap', async () => {
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const refusal = Response.json(
      { error: { code: 'private-canary', message: 'private-canary' } },
      { status: 403 }
    );
    const decode = jest.spyOn(refusal, 'json');
    fetchMock.mockImplementation(() => delayed);
    const view = await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await waitFor(() =>
      expect(paths().filter((path) => path.endsWith('/actor-bound'))).toHaveLength(1)
    );
    mockReady = false;
    await view.rerender(<ChannelConnectionHost />);
    expect(screen.getByTestId('channel-connection-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    await act(async () => {
      finish(refusal);
      await delayed;
    });
    mockReady = true;
    await view.rerender(<ChannelConnectionHost />);
    expect(await screen.findByTestId('channel-connection-no-access')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    expect(paths().filter((path) => path.endsWith('/actor-bound'))).toHaveLength(1);
    expect(decode).not.toHaveBeenCalled();
  });

  it('treats a 403 capability read as no-access, and a brief outage as unconfirmed with a retry', async () => {
    mockCapabilityError = new ApiError(403, 'forbidden', 'No');
    const view = await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    expect(screen.getByTestId('channel-connection-no-access')).toBeOnTheScreen();
    mockCapabilityError = new ApiError(503, 'unavailable', 'Later');
    await view.rerender(<ChannelConnectionHost />);
    expect(screen.getByTestId('channel-connection-access-unconfirmed')).toBeOnTheScreen();
    expect(screen.queryByTestId('channel-readiness')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ChannelConnectionHost synthetic lifecycle (default off)', () => {
  const setupUrl = `${ORIGIN}/connect/whatsapp#workspaceId=${WORKSPACE}&ticket=${TICKET}`;
  let scopes: SyntheticChannelScope[];
  let open: jest.Mock;
  const synthetic = {
    whatsapp: (scope: SyntheticChannelScope) => {
      scopes.push(scope);
      return (
        <SyntheticWhatsAppLifecycle
          openSyntheticSetup={open}
          scope={scope}
          syntheticClient={{ baseUrl: ORIGIN, trustedSetupOrigin: ORIGIN, fetch: fetchMock }}
        />
      );
    },
  };
  beforeEach(() => {
    scopes = [];
    open = jest.fn();
  });

  it('mounts nothing synthetic and sends no connect request unless a lifecycle is injected', async () => {
    await render(<ChannelConnectionHost />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    expect(screen.queryByTestId('channel-synthetic-slots')).toBeNull();
    expect(screen.queryByTestId('synthetic-whatsapp-lifecycle')).toBeNull();
    expect(paths().some((path) => path.includes('/channels/'))).toBe(false);
  });

  it('binds an injected lifecycle to the current member and lets it start, with no real credential or send', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/inbox/setup/actor-bound')) {
        return Response.json({ memberId: MEMBER, health: health() });
      }
      return Response.json(
        { attemptId: ATTEMPT, setupUrl, expiresAt: '2027-01-02T00:00:00Z' },
        { status: 201 }
      );
    });
    await render(<ChannelConnectionHost synthetic={synthetic} />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    expect(scopes.at(-1)).toMatchObject({
      workspaceId: WORKSPACE,
      memberId: MEMBER,
      actorUserId: USER,
      permissions: ADMIN,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Start synthetic setup' }));
    expect(
      paths().filter((path) => path.endsWith('/inbox/channels/whatsapp/connect'))
    ).toHaveLength(1);
    expect(open).toHaveBeenCalledWith(setupUrl);
    // Starting an attempt is not a connection: nothing says connected.
    expect(screen.getByText('Check the setup attempt for its result.')).toBeOnTheScreen();
    expect(screen.getByTestId('channel-status-whatsapp')).toHaveTextContent(
      /not available here yet/
    );
  });

  it('retires the lifecycle and aborts its in-flight request when the selection changes', async () => {
    let resolveStart!: (response: Response) => void;
    fetchMock.mockImplementation((input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/inbox/setup/actor-bound')) {
        return Promise.resolve(Response.json({ memberId: MEMBER, health: health() }));
      }
      return new Promise((done) => {
        resolveStart = done;
      });
    });
    const view = await render(<ChannelConnectionHost synthetic={synthetic} />, {
      wrapper: Wrapper,
    });
    await screen.findByText('Local checks passed');
    await fireEvent.press(screen.getByRole('button', { name: 'Start synthetic setup' }));
    const connectCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/connect'));
    const signal = connectCall?.[1]?.signal;
    const firstScope = scopes[0]!;
    mockWorkspace = { id: OTHER_WORKSPACE, role: 'admin', permissions: ADMIN };
    await view.rerender(<ChannelConnectionHost synthetic={synthetic} />);
    expect(firstScope.authSignal.aborted).toBe(true);
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      resolveStart(
        Response.json(
          { attemptId: ATTEMPT, setupUrl, expiresAt: '2027-01-02T00:00:00Z' },
          { status: 201 }
        )
      );
    });
    // The retired answer never opens a setup page.
    expect(open).not.toHaveBeenCalled();
    expect(scopes.at(-1)?.workspaceId).toBe(OTHER_WORKSPACE);
  });

  it('removes the lifecycle and aborts its scope when access is refused, and makes no further request', async () => {
    const view = await render(<ChannelConnectionHost synthetic={synthetic} />, {
      wrapper: Wrapper,
    });
    await screen.findByText('Local checks passed');
    const scope = scopes[0]!;
    const before = fetchMock.mock.calls.length;
    await act(async () => mockRefused?.(new ApiError(403, 'forbidden', 'No')));
    await view.rerender(<ChannelConnectionHost synthetic={synthetic} />);
    expect(scope.authSignal.aborted).toBe(true);
    expect(screen.queryByTestId('synthetic-whatsapp-lifecycle')).toBeNull();
    expect(screen.getByTestId('channel-connection-no-access')).toBeOnTheScreen();
    expect(fetchMock.mock.calls.length).toBe(before);
  });

  it('never mounts an injected lifecycle for a member without channels.manage', async () => {
    mockWorkspace = { id: WORKSPACE, role: 'agent', permissions: ['inbox.read'] };
    await render(<ChannelConnectionHost synthetic={synthetic} />, { wrapper: Wrapper });
    expect(scopes).toEqual([]);
    expect(screen.queryByTestId('synthetic-whatsapp-lifecycle')).toBeNull();
  });
});
