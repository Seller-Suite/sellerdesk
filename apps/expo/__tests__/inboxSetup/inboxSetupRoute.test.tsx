import { ApiClientProvider, createApiClient } from '@repo/api-client';
import type { Permission, ReceiptHealth } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';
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
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serve = async (url) => Response.json(health({ workspaceId: workspaceOf(url) }));
  fetchMock.mockImplementation(async (input, init) => serve(new URL(String(input)), init));
  transport = createApiClient('http://api.test', { fetch: fetchMock });
});
afterEach(() => queryClient.clear());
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
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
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
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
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
    const view = await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(screen.getByTestId('readiness-loading')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
    mockPending = false;
    mockRefetching = false;
    mockSessionError = undefined;
    mockSessionUserId = USER;
    mockReady = true;
    await view.rerender(<InboxSetupRoute />);
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows loading and asks nothing without a user, session or workspace', async () => {
    mockUser = undefined;
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(screen.getByTestId('inbox-readiness-host-loading')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks nothing of a member without the permission and shows the access message', async () => {
    mockWorkspace = { id: WORKSPACE, role: 'agent', permissions: ['inbox.read'] };
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a body for another workspace, a forged ready verdict and an extra field', async () => {
    serve = async () => Response.json(health({ workspaceId: OTHER_WORKSPACE }));
    const view = await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(await screen.findByText(/did not belong to this workspace/i)).toBeOnTheScreen();
    expect(screen.queryByText('Local checks passed')).toBeNull();

    serve = async () =>
      Response.json({ ...health(), overall: 'ready', providerVerification: 'verified' });
    await view.unmount();
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(await screen.findByText(/Something went wrong/)).toBeOnTheScreen();
    expect(screen.queryByText('Ready to receive messages')).toBeNull();

    serve = async () => Response.json({ ...health(), providerEventRef: 'wamid.canary' });
    await view.unmount();
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(screen.queryByText('Local checks passed')).toBeNull());
    expect(JSON.stringify(screen.toJSON())).not.toContain('canary');
  });

  it('starts a new read for a new workspace and never shows the earlier workspace late result', async () => {
    const first = deferred<Response>();
    const answers = [first.promise];
    serve = async (url) =>
      answers.shift() ?? Response.json(health({ workspaceId: workspaceOf(url) }));
    const view = await render(<InboxSetupRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    mockWorkspace = { id: OTHER_WORKSPACE, role: 'admin', permissions: ADMIN };
    await view.rerender(<InboxSetupRoute />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(new URL(String(setupCalls()[1]![0])).pathname).toBe(
      `/api/workspaces/${OTHER_WORKSPACE}/inbox/setup`
    );
    await act(async () => {
      first.resolve(Response.json(health({ overall: 'attention' })));
      await first.promise;
    });
    expect(await screen.findByText('Local checks passed')).toBeOnTheScreen();
    expect(screen.queryByText('Needs attention')).toBeNull();
  });

  it('refreshes the workspace list once on a refusal, latches it and reads nothing more', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    serve = async () => new Response(null, { status: 403 });
    const view = await render(<InboxSetupRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    mockReady = false;
    await view.rerender(<InboxSetupRoute />);
    mockReady = true;
    await view.rerender(<InboxSetupRoute />);
    expect(screen.getByText('You cannot view setup readiness')).toBeOnTheScreen();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('latches a late refusal of a refresh and drops the snapshot that was on screen', async () => {
    await render(<InboxSetupRoute />, { wrapper: Wrapper });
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

  it('is not wired into any route or navigation, so nothing mounts it at runtime', () => {
    const wired = [
      ...sourceTexts(nodePath.resolve(__dirname, '../../src/app')),
      ...sourceTexts(nodePath.resolve(__dirname, '../../src/shell')),
    ];
    expect(
      wired.some((text) => /inboxSetup|InboxSetupRoute|inbox-setup|inbox-readiness/.test(text))
    ).toBe(false);
  });
});
