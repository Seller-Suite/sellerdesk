import {
  ApiClientProvider,
  createActorBoundReceiptHealthClient,
  createApiClient,
} from '@repo/api-client';
import {
  READINESS_CHECK_KEYS,
  WorkspaceRole,
  type Permission,
  type ReceiptHealth,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { type PropsWithChildren } from 'react';
import { Platform } from 'react-native';

import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';
import type { RootSessionProof } from '@/auth/rootSessionAuthority';
import { ChannelConnectionHost } from '@/channelConnection/channelConnectionHost';
import { ReceiptHealthClientProvider } from '@/channelConnection/receiptHealthClientContext';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { createMemoryStorage } from '../utils/shellTestProviders';

// Unlike the host suite, nothing about the member proof is mocked: the real capability reader, the real workspace
// selection provider and the real session-atom and client binding decide whether the readiness read may start.
const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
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

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    const { useLayoutEffect } = jest.requireActual('react');
    useLayoutEffect(callback, [callback]);
  },
}));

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
function health(): ReceiptHealth {
  return {
    workspaceId: WORKSPACE,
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
const paths = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
const globalWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window;
const platformBefore = Platform.OS;

beforeEach(() => {
  jest.clearAllMocks();
  mockSession.isRefetching = false;
  onlineManager.setOnline(true);
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  if (globalWindow) {
    globalWindow.addEventListener = jest.fn();
    globalWindow.removeEventListener = jest.fn();
  }
  fetchMock.mockImplementation(async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/write-capabilities')) {
      return Response.json({
        workspaceId: WORKSPACE,
        memberId: MEMBER,
        permissions: WORKSPACE_ITEM.permissions,
        currency: 'INR',
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    }
    if (pathname.endsWith('/inbox/setup/actor-bound')) {
      return Response.json({ memberId: MEMBER, health: health() });
    }
    return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
  });
});
afterAll(() =>
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => platformBefore })
);

// Mounts the host under the canonical root bindings, or under a standalone provider with no selection host.
function mount({ withSelectionHost }: { withSelectionHost: boolean }) {
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  const receiptClient = createActorBoundReceiptHealthClient('http://api.test', {
    fetch: fetchMock,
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
  function Wrapper({ children }: PropsWithChildren) {
    const provider = (
      <WorkspaceProvider storage={storage} userId={USER} workspaces={[WORKSPACE_ITEM]}>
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
