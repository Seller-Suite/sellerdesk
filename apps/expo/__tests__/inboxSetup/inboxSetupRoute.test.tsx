import { ApiClientProvider, createApiClient, getReceiptHealth } from '@repo/api-client';
import type { Permission, ReceiptHealth, WorkspaceWriteCapabilities } from '@repo/contracts';
import type { ReadinessActorBinding, ReadinessActorSnapshotReader } from '@repo/inbox-readiness';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, useMemo, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { InboxSetupRoute } from '@/inboxSetup/inboxSetupRoute';

import { nodeFileSystem, nodePath } from '../utils/nodeCore';

// Jest provides __dirname at runtime; it is declared here because apps/expo has no Node typings.
declare const __dirname: string;

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const USER = 'TEST-ONLY user';
const ADMIN: Permission[] = ['channels.manage', 'inbox.read'];
const NOW = '2026-12-30T10:00:00.000Z';
const NO_CODES = {
  invalid_receipt: 0,
  lease_expired: 0,
  status_held: 0,
  identity_held: 0,
  other: 0,
};

let mockWorkspace: { id: string; role: string; permissions: Permission[] } | undefined;
let mockUser: string | undefined;
let mockSession: string | undefined;
let mockSessionUserId: string | undefined;
let mockReady: boolean;
let mockPending = false;
let mockRefetching = false;
let mockSessionError: Error | undefined;
let mockProofReady = true;
let mockProofRevision = 0;
let mockMemberId = '11111111-1111-4111-8111-111111111111';
let mockCurrentProof: WorkspaceWriteCapabilities | null = null;
let mockReaderAvailable = true;
let mockServerActorOverride: Partial<ReadinessActorBinding> = {};
let mockFixtureActor: ReadinessActorBinding | null = null;
const isCurrentProof = (proof: WorkspaceWriteCapabilities | null) =>
  mockProofReady && proof !== null && proof === mockCurrentProof;
// Synthetic network proof drives tests only. Actual route uses strict browser proof, not onlineManager.
jest.mock('@/inboxSetup/useIsOnline', () => {
  const actual = jest.requireActual('@/inboxSetup/useIsOnline');
  const { onlineManager } = jest.requireActual('@tanstack/react-query');
  const { useState, useSyncExternalStore } = jest.requireActual('react');
  return {
    ...actual,
    useBrowserConnection: () => {
      const [store] = useState(() =>
        actual.createBrowserConnectionStore(() => onlineManager.isOnline())
      );
      const snapshot = useSyncExternalStore(
        (listener: () => void) => {
          const detachStore = store.subscribe(listener);
          const detachOnline = onlineManager.subscribe(store.onChange);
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
function FixturePage() {
  const workspace = mockWorkspace;
  const memberId = mockMemberId;
  const proofReady = mockProofReady;
  const proofRevision = mockProofRevision;
  const proof = useMemo<WorkspaceWriteCapabilities | null>(
    () =>
      workspace && proofReady
        ? {
            workspaceId: workspace.id,
            memberId,
            permissions: workspace.permissions,
            currency: null,
            canCreateOrder: false,
            canCreateProduct: false,
            canAdjustStock: false,
          }
        : null,
    // The fixture revision models a fresh authority object for the same exact identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspace, memberId, proofReady, proofRevision]
  );
  const fixtureUser = mockUser;
  const fixtureSession = mockSession;
  const actorOverride = mockServerActorOverride;
  useLayoutEffect(() => {
    mockCurrentProof = proof;
    mockFixtureActor =
      workspace && fixtureUser && fixtureSession && proof
        ? {
            workspaceId: workspace.id,
            userId: fixtureUser,
            sessionId: fixtureSession,
            memberId: proof.memberId,
            ...actorOverride,
          }
        : null;
  }, [workspace, fixtureUser, fixtureSession, proof, actorOverride]);
  const client = transport;
  // Test-only actor envelope from a synthetic server fixture, NOT proof produced by the current GET.
  const reader = useMemo<ReadinessActorSnapshotReader>(
    () => ({
      client,
      read: async (expected, signal) => {
        const actor = mockFixtureActor;
        if (!actor) throw new Error('missing synthetic actor');
        const health = await getReceiptHealth(
          client,
          { workspaceId: expected.workspaceId },
          { signal }
        );
        return { actor, health };
      },
    }),
    [client]
  );
  return (
    <InboxSetupRoute
      reader={mockReaderAvailable ? reader : null}
      memberAuthority={{ capability: proof, isCurrent: isCurrentProof }}
    />
  );
}

// Every press handler the screen's buttons were rendered with, so a test can keep one from an earlier render.
const mockButtonRenders: { label: string; onPress?: () => void }[] = [];
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const react = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => void }) => {
      mockButtonRenders.push({ label: props.label, onPress: props.onPress });
      return react.createElement(actual.Button, props);
    },
  };
});

// The press handler the newest render of the named button holds.
function latestPressHandler(label: string) {
  return mockButtonRenders.filter((render) => render.label === label).at(-1)?.onPress;
}

// The route test bypasses the Expo navigator and its safe-area provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: mockReady }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      isPending: mockPending,
      isRefetching: mockRefetching,
      error: mockSessionError,
      data: mockUser
        ? {
            user: { id: mockUser },
            session: mockSession ? { id: mockSession, userId: mockSessionUserId } : undefined,
          }
        : undefined,
    }),
  },
}));

// A synthetic snapshot of the contract for one workspace; only counts and closed states, no identifiers.
function health(overrides: Partial<ReceiptHealth> = {}): ReceiptHealth {
  return {
    workspaceId: WORKSPACE,
    generatedAt: NOW,
    overall: 'local_checks_passed',
    providerVerification: 'unverified',
    receipts: {
      byStatus: { pending: 0, processing: 0, done: 12, failed: 0, dead: 0 },
      byEventType: { inbound_message: 9, echo_message: 0, message_status: 3 },
      bySource: { whatsapp: 12, instagram: 0 },
      failedByError: NO_CODES,
      deadByError: NO_CODES,
      oldestUnfinishedAgeSeconds: null,
      lastProcessedAt: NOW,
    },
    recentDead: [],
    channels: {
      total: 1,
      byStatus: {
        connecting: 0,
        connected: 1,
        reauthorization_required: 0,
        disconnected: 0,
        error: 0,
      },
    },
    checks: [
      'webhookVerifyToken',
      'appSecret',
      'secretsEncryption',
      'receiveLoop',
      'channelConnected',
      'receiptBacklog',
      'deadReceipts',
      'providerPermissions',
      'appReview',
    ].map((key) => ({
      key: key as ReceiptHealth['checks'][number]['key'],
      state: key === 'providerPermissions' || key === 'appReview' ? 'not_checked' : 'ok',
    })),
    ...overrides,
  };
}

// A valid snapshot that reads differently from `health()`: the verdict is Needs attention, with two failing checks.
function unhealthy(overrides: Partial<ReceiptHealth> = {}): ReceiptHealth {
  const base = health(overrides);
  return {
    ...base,
    overall: 'attention',
    checks: base.checks.map((check) =>
      check.key === 'webhookVerifyToken' || check.key === 'deadReceipts'
        ? { ...check, state: 'attention' as const }
        : check
    ),
  };
}

const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>();
let transport: ReturnType<typeof createApiClient>;
let serve: (url: URL, init?: RequestInit) => Promise<Response>;
let queryClient: QueryClient;
const setupCalls = () =>
  fetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith('/inbox/setup'));
const workspaceOf = (url: URL) => url.pathname.split('/')[3] ?? '';

function Wrapper({ children }: PropsWithChildren) {
  const [client] = useState(() => queryClient);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>
        <ApiClientProvider client={transport}>{children}</ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** A promise the test settles by hand, to hold a read in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  onlineManager.setOnline(true);
  const narrow = { width: 390, height: 800, scale: 1, fontScale: 1 };
  Dimensions.set({ window: narrow, screen: narrow });
  mockWorkspace = { id: WORKSPACE, role: 'admin', permissions: ADMIN };
  mockUser = USER;
  mockSession = 'TEST-ONLY session';
  mockSessionUserId = USER;
  mockReady = true;
  mockPending = false;
  mockRefetching = false;
  mockSessionError = undefined;
  mockProofReady = true;
  mockProofRevision = 0;
  mockMemberId = '11111111-1111-4111-8111-111111111111';
  mockCurrentProof = null;
  mockReaderAvailable = true;
  mockFixtureActor = null;
  mockServerActorOverride = {};
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serve = async (url) => Response.json(health({ workspaceId: workspaceOf(url) }));
  fetchMock.mockImplementation(async (input, init) => serve(new URL(String(input)), init));
  transport = createApiClient('http://api.test', { fetch: fetchMock });
});
afterEach(() => {
  onlineManager.setOnline(true);
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

/** Source files under a folder, as text, to prove the readiness route is not wired into the app. */
function sourceTexts(folder: string): string[] {
  return nodeFileSystem.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = nodePath.join(folder, entry.name);
    if (entry.isDirectory()) return sourceTexts(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [nodeFileSystem.readFileSync(path, 'utf8')] : [];
  });
}

describe('InboxSetupRoute', () => {
  it('reads the real typed setup route for the settled admin and says local checks passed, Meta unverified', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.getByTestId('readiness-provider-note')).toHaveTextContent(/Meta is not verified/);
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
    const [url, init] = setupCalls()[0]!;
    expect(new URL(String(url)).origin).toBe('http://api.test');
    expect(new URL(String(url)).pathname).toBe(`/api/workspaces/${WORKSPACE}/inbox/setup`);
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    // Nothing but this one read went out: no provider, no other path, no other method.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows only counts and states: no workspace or user identifier reaches the screen', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    const text = JSON.stringify(screen.toJSON());
    for (const marker of [WORKSPACE, USER, 'TEST-ONLY session', 'wamid', 'access_token']) {
      expect(text).not.toContain(marker);
    }
  });

  it.each([
    ['the session is pending', () => (mockPending = true)],
    ['the session is refreshing', () => (mockRefetching = true)],
    ['the session failed', () => (mockSessionError = new Error('TEST-ONLY'))],
    ['the session belongs to another user', () => (mockSessionUserId = 'someone-else')],
    ['the workspace selection has not settled', () => (mockReady = false)],
  ])('reads nothing while %s, and reads once after it settles', async (_label, hold) => {
    hold();
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByTestId('readiness-loading')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
    mockPending = false;
    mockRefetching = false;
    mockSessionError = undefined;
    mockSessionUserId = USER;
    mockReady = true;
    await view.rerender(<FixturePage />);
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads nothing when no approved actor-bound reader exists', async () => {
    mockReaderAvailable = false;
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByText('Setup readiness unavailable')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText('Local checks passed')).toBeNull();
  });

  it.each(['memberId', 'workspaceId', 'userId', 'sessionId'] as const)(
    'rejects the synthetic actor-bound snapshot for a replaced %s even when the health workspace matches',
    async (field) => {
      mockServerActorOverride = { [field]: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' };
      await render(<FixturePage />, { wrapper: Wrapper });
      expect(
        await screen.findByText(/could not be verified for your current account/i)
      ).toBeOnTheScreen();
      expect(screen.queryByText('Local checks passed')).toBeNull();
    }
  );

  it('hides and purges a cached result when current proof is retired by a cache notification', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    const oldRefresh = latestPressHandler('Refresh');
    if (!oldRefresh) throw new Error('Missing retained refresh control');
    mockProofReady = false;
    await act(async () => {
      queryClient.setQueryData(['synthetic-current-proof'], 'retired');
      oldRefresh();
      // The imperative proof must block dispatch even before the batched cache notification commits.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Wait for actual batched observer retirement, not a timer or forced rerender.
    await waitFor(() => {
      expect(screen.queryByText('Local checks passed')).toBeNull();
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['inbox', 'setup'] })
          .every((query) => query.state.data === undefined)
      ).toBe(true);
    });
    await act(async () => oldRefresh());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Local checks passed')).toBeNull();
  });

  it('drops an earlier private result when fresh proof replaces the same member in one render', async () => {
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    const fresh = deferred<Response>();
    serve = async () => fresh.promise;
    mockProofRevision += 1;
    await view.rerender(<FixturePage />);
    expect(screen.queryByText('Local checks passed')).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => fresh.resolve(Response.json(health())));
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
  });

  it('requires current member proof before any private GET', async () => {
    mockProofReady = false;
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
    mockProofReady = true;
    await view.rerender(<FixturePage />);
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retires held results and refresh across member A-B-A with unchanged session and grants', async () => {
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    const oldRefresh = latestPressHandler('Refresh');
    const late = deferred<Response>();
    serve = async () => late.promise;
    await act(async () => oldRefresh?.());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const firstMember = mockMemberId;
    mockMemberId = '22222222-2222-4222-8222-222222222222';
    serve = async () => Response.json(health());
    await view.rerender(<FixturePage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await screen.findByText('Local checks passed');
    mockMemberId = firstMember;
    await view.rerender(<FixturePage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await screen.findByText('Local checks passed');
    await act(async () => oldRefresh?.());
    await act(async () => late.resolve(Response.json(unhealthy())));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('latches same-auth late refusal across a missing pending session and member proof', async () => {
    const late = deferred<Response>();
    serve = async () => late.promise;
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    mockUser = undefined;
    mockPending = true;
    mockProofReady = false;
    await view.rerender(<FixturePage />);
    await act(async () => late.resolve(new Response(null, { status: 403 })));
    mockUser = USER;
    mockPending = false;
    mockProofReady = true;
    await view.rerender(<FixturePage />);
    expect(await screen.findByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows loading and asks nothing without a user, session or workspace', async () => {
    mockUser = undefined;
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByTestId('inbox-readiness-host-loading')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks nothing of a member without the permission and shows the access message', async () => {
    mockWorkspace = { id: WORKSPACE, role: 'agent', permissions: ['inbox.read'] };
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a body for another workspace, a forged ready verdict and an extra field', async () => {
    serve = async () => Response.json(health({ workspaceId: OTHER_WORKSPACE }));
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText(/did not belong to this workspace/i)).toBeOnTheScreen();
    expect(screen.queryByText('Local checks passed')).toBeNull();

    serve = async () =>
      Response.json({ ...health(), overall: 'ready', providerVerification: 'verified' });
    await view.unmount();
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText(/Something went wrong/)).toBeOnTheScreen();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();

    serve = async () => Response.json({ ...health(), providerEventRef: 'wamid.canary' });
    await view.unmount();
    await render(<FixturePage />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.queryByText('Local checks passed')).toBeNull());
    expect(JSON.stringify(screen.toJSON())).not.toContain('canary');
  });

  it('starts a new read for a new workspace and never shows the earlier workspace late result', async () => {
    const first = deferred<Response>();
    const answers = [first.promise];
    serve = async (url) =>
      answers.shift() ?? Response.json(health({ workspaceId: workspaceOf(url) }));
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    mockWorkspace = { id: OTHER_WORKSPACE, role: 'admin', permissions: ADMIN };
    await view.rerender(<FixturePage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(new URL(String(setupCalls()[1]![0])).pathname).toBe(
      `/api/workspaces/${OTHER_WORKSPACE}/inbox/setup`
    );
    await act(async () => {
      first.resolve(Response.json(unhealthy()));
      await first.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('refreshes the workspace list once on a refusal, latches it and reads nothing more', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    serve = async () => new Response(null, { status: 403 });
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    mockReady = false;
    await view.rerender(<FixturePage />);
    mockReady = true;
    await view.rerender(<FixturePage />);
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('latches a late refusal of a refresh and drops the snapshot that was on screen', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    serve = async () => new Response(null, { status: 401 });
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByText('Local checks passed')).toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .filter((q) => q.state.data !== undefined)
    ).toEqual([]);
  });

  it('is only integrated through the dedicated channel readiness feature', () => {
    const appRoot = nodePath.resolve(__dirname, '../../src/app');
    const referencing = (folder: string) =>
      nodeFileSystem
        .readdirSync(folder, { withFileTypes: true })
        .filter((entry) => !entry.isDirectory())
        .filter((entry) =>
          /inboxSetup|InboxSetupRoute|inbox-readiness/.test(
            nodeFileSystem.readFileSync(nodePath.join(folder, entry.name), 'utf8')
          )
        )
        .map((entry) => entry.name);
    expect(referencing(nodePath.join(appRoot, '(workspace)'))).toEqual([]);
    // The Settings link is staged separately, so no navigation file points at it yet.
    const navigation = sourceTexts(nodePath.resolve(__dirname, '../../src/shell'));
    expect(navigation.some((text) => /inbox-setup|inboxSetup|InboxSetupRoute/.test(text))).toBe(
      false
    );
  });
});

describe('InboxSetupRoute freshness while offline', () => {
  const heldData = () =>
    queryClient
      .getQueryCache()
      .getAll()
      .filter((q) => q.state.data !== undefined);
  const goOffline = () => act(async () => onlineManager.setOnline(false));
  const goOnline = () => act(async () => onlineManager.setOnline(true));

  it('hides a cached success when the device goes offline and reads a fresh one on reconnect, never the old snapshot', async () => {
    serve = async (url) => Response.json(unhealthy({ workspaceId: workspaceOf(url) }));
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByTestId('readiness-overall')).toHaveTextContent(/Needs attention/);
    await goOffline();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(screen.getByText('You are offline')).toBeOnTheScreen();
    expect(heldData()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const recovery = deferred<Response>();
    serve = async () => recovery.promise;
    await goOnline();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.getByTestId('readiness-loading')).toBeOnTheScreen();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {
      recovery.resolve(Response.json(health()));
      await recovery.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads nothing while offline on arrival and reads once when connected', async () => {
    onlineManager.setOnline(false);
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByText('You are offline')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
    await goOnline();
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('hides a shown error and its retry while offline, and sends nothing for the retained retry handler', async () => {
    serve = async () => {
      throw new TypeError('TEST-ONLY network down');
    };
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: 'Try again' });
    const retryHandler = latestPressHandler('Try again');
    expect(retryHandler).toEqual(expect.any(Function));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await goOffline();
    expect(screen.queryByText(/connection failed/i)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText('You are offline')).toBeOnTheScreen();
    // The retry from before the offline spell is still held by the test; calling it reads nothing.
    await act(async () => retryHandler?.());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(heldData()).toEqual([]);
    // Back online the screen reads by itself once; the retry kept from before the spell adds nothing.
    await goOnline();
    await act(async () => retryHandler?.());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends nothing for a refresh handler kept from a shown snapshot once offline', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByRole('button', { name: 'Refresh' });
    const refreshHandler = latestPressHandler('Refresh');
    expect(refreshHandler).toEqual(expect.any(Function));
    await goOffline();
    await act(async () => refreshHandler?.());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Local checks passed')).toBeNull();
    // Back online there is one read of the visit, not one more for the handler kept from before.
    await goOnline();
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('latches a late refusal of a read begun before going offline: once, and the visit stays closed after reconnect', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const late = deferred<Response>();
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    serve = async () => late.promise;
    await fireEvent.press(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await goOffline();
    expect(screen.queryByText('Local checks passed')).toBeNull();
    await act(async () => {
      late.resolve(new Response(null, { status: 403 }));
      await late.promise;
    });
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    await goOnline();
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(screen.queryByText('Local checks passed')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(heldData()).toEqual([]);
  });

  it('retires a held read across a same-act offline-online ABA even though the final state is online', async () => {
    const stale = deferred<Response>();
    serve = async () => stale.promise;
    await render(<FixturePage />, { wrapper: Wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    serve = async () => Response.json(health());
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(setupCalls()[0]![1]?.signal?.aborted).toBe(true);
    await screen.findByText('Local checks passed');
    await act(async () => stale.resolve(Response.json(unhealthy())));
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never shows the late success of a read begun before going offline', async () => {
    const stale = deferred<Response>();
    serve = async () => stale.promise;
    await render(<FixturePage />, { wrapper: Wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await goOffline();
    expect(setupCalls()[0]![1]?.signal?.aborted).toBe(true);
    serve = async () => new Promise<Response>(() => undefined);
    await goOnline();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => {
      stale.resolve(Response.json(unhealthy()));
      await stale.promise;
    });
    expect(screen.queryByText('Needs attention')).toBeNull();
    expect(heldData()).toEqual([]);
  });

  it('the staged route adapter only ever sends GETs to the setup path', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    await goOffline();
    expect(screen.getByText('You are offline')).toBeOnTheScreen();
    expect(screen.queryByText('Local checks passed')).toBeNull();
    await goOnline();
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(
      fetchMock.mock.calls.every(
        ([url, init]) =>
          init?.method === 'GET' &&
          new URL(String(url)).origin === 'http://api.test' &&
          new URL(String(url)).pathname === `/api/workspaces/${WORKSPACE}/inbox/setup`
      )
    ).toBe(true);
  });
});

describe('InboxSetupPage (staged adapter)', () => {
  it('serves the same authenticated host: one typed read, local checks passed, no Ready claim', async () => {
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(String(setupCalls()[0]![0])).pathname).toBe(
      `/api/workspaces/${WORKSPACE}/inbox/setup`
    );
  });

  it('fails closed on the route: no permission or unsettled selection asks nothing', async () => {
    mockWorkspace = { id: WORKSPACE, role: 'agent', permissions: ['inbox.read'] };
    const view = await render(<FixturePage />, { wrapper: Wrapper });
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    mockWorkspace = { id: WORKSPACE, role: 'admin', permissions: ADMIN };
    mockReady = false;
    await view.rerender(<FixturePage />);
    expect(screen.getByTestId('readiness-loading')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a network failure',
      () => Promise.reject(new TypeError('TEST-ONLY offline')),
      /connection failed/i,
    ],
    [
      'a server error',
      () => Promise.resolve(new Response(null, { status: 500 })),
      /Something went wrong/,
    ],
  ])(
    'offers a retry after %s and recovers without claiming lost access',
    async (_l, fail, message) => {
      let failing = true;
      serve = async (url) =>
        failing ? fail() : Response.json(health({ workspaceId: workspaceOf(url) }));
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      await render(<FixturePage />, { wrapper: Wrapper });
      expect(await screen.findByText(message)).toBeOnTheScreen();
      expect(screen.queryByText('Local checks passed')).toBeNull();
      failing = false;
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(invalidate).not.toHaveBeenCalled();
    }
  );

  it('shows the empty state of a workspace with no channel and no receipts, as attention, never ready', async () => {
    const empty = health();
    serve = async () =>
      Response.json({
        ...empty,
        overall: 'attention',
        receipts: {
          ...empty.receipts,
          byStatus: { pending: 0, processing: 0, done: 0, failed: 0, dead: 0 },
          byEventType: { inbound_message: 0, echo_message: 0, message_status: 0 },
          bySource: { whatsapp: 0, instagram: 0 },
          lastProcessedAt: null,
        },
        channels: {
          ...empty.channels,
          total: 0,
          byStatus: { ...empty.channels.byStatus, connected: 0 },
        },
        checks: empty.checks.map((check) =>
          check.key === 'channelConnected' ? { ...check, state: 'attention' } : check
        ),
      });
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText('No channel is connected.')).toBeOnTheScreen();
    expect(screen.getByText(/No dead receipts\./)).toBeOnTheScreen();
    expect(screen.getByTestId('readiness-overall')).toHaveTextContent(/Needs attention/);
    expect(screen.queryByText('Ready to receive messages')).toBeNull();
  });

  it('bounds the dead list to what the snapshot lists and says how many exist', async () => {
    const dead = {
      source: 'whatsapp',
      eventType: 'message_status',
      errorCode: 'status_held',
      attempts: 6,
      receivedAt: NOW,
      parkedAt: NOW,
    } as const;
    const base = health();
    serve = async () =>
      Response.json({
        ...base,
        overall: 'attention',
        receipts: { ...base.receipts, byStatus: { ...base.receipts.byStatus, dead: 25 } },
        recentDead: Array.from({ length: 20 }, () => dead),
        checks: base.checks.map((check) =>
          check.key === 'deadReceipts' ? { ...check, state: 'attention' } : check
        ),
      });
    await render(<FixturePage />, { wrapper: Wrapper });
    expect(await screen.findByText('Showing 20 of 25')).toBeOnTheScreen();
    expect(screen.getAllByTestId('dead-receipt')).toHaveLength(20);
  });

  it.each([
    ['narrow', 390],
    ['wide', 1280],
  ])('keeps every section on a %s screen', async (_label, width) => {
    Dimensions.set({
      window: { width, height: 800, scale: 1, fontScale: 1 },
      screen: { width, height: 800, scale: 1, fontScale: 1 },
    });
    await render(<FixturePage />, { wrapper: Wrapper });
    await screen.findByText('Local checks passed');
    expect(screen.getByTestId('readiness-body')).toBeOnTheScreen();
    expect(screen.getByTestId('readiness-provider-note')).toBeOnTheScreen();
    expect(screen.getByText(/No dead receipts\./)).toBeOnTheScreen();
  });
});
