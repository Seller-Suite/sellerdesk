import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';

import OverviewRoute from '@/app/(workspace)/home';

import {
  AGENT_PERMISSIONS,
  OVERVIEW_OTHER_WORKSPACE_ID,
  OVERVIEW_WORKSPACE_ID,
  buildCapabilities,
  buildHealth,
  buildSelectedWorkspace,
} from '../utils/overviewFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

let mockWorkspace: ReturnType<typeof buildSelectedWorkspace>;
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: true }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    signOut: jest.fn(),
    useSession: () => ({
      isPending: false,
      isRefetching: false,
      error: undefined,
      data: {
        user: {
          id: 'user-1',
          name: 'TEST-ONLY Asha',
          email: 'asha@example.test',
          emailVerified: true,
        },
        session: { id: 'session-1', userId: 'user-1' },
      },
    }),
  },
}));

const CAPABILITIES_URL = `http://api.test/api/workspaces/${OVERVIEW_WORKSPACE_ID}/write-capabilities`;
const READINESS_URL = `http://api.test/api/workspaces/${OVERVIEW_WORKSPACE_ID}/inbox/setup`;

type Reply = () => Response;
let replies: Record<string, Reply>;
let requests: { url: string; method: string; cache: RequestCache | undefined }[];
let queryClient: QueryClient;

/** A synthetic server: answers by URL and records what the real typed client actually sent. */
const fakeFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = input instanceof Request ? input : undefined;
  const url = request?.url ?? String(input);
  requests.push({
    url,
    method: request?.method ?? init?.method ?? 'GET',
    cache: init?.cache ?? request?.cache,
  });
  const reply = replies[url];
  if (!reply) throw new Error(`unexpected request ${url}`);
  return reply();
}) as unknown as typeof fetch;

/** The real typed client around the synthetic server, with the real query client. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => queryClient.clear(), []);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={createApiClient('http://api.test', { fetch: fakeFetch })}>
          {children}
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

afterEach(() => {
  platformOs.restore();
});

beforeEach(() => {
  platformOs = jest.replaceProperty(Platform, 'OS', 'web');
  jest.clearAllMocks();
  requests = [];
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  Dimensions.set({
    window: { width: 1280, height: 900, scale: 1, fontScale: 1 },
    screen: { width: 1280, height: 900, scale: 1, fontScale: 1 },
  });
  mockWorkspace = buildSelectedWorkspace();
  replies = {
    [CAPABILITIES_URL]: () => Response.json(buildCapabilities()),
    [READINESS_URL]: () => Response.json(buildHealth()),
  };
});

describe('Overview over the real typed client', () => {
  it('sends only these two private GETs for the selected business, uncached, and renders their answers', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(requests.map(({ url, method }) => `${method} ${url}`).sort()).toEqual(
      [`GET ${CAPABILITIES_URL}`, `GET ${READINESS_URL}`].sort()
    );
    expect(requests.every(({ cache }) => cache === 'no-store')).toBe(true);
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

  it('rejects an answer that names another business and offers a retry instead of showing it', async () => {
    replies[CAPABILITIES_URL] = () =>
      Response.json(buildCapabilities({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID }));
    replies[READINESS_URL] = () =>
      Response.json(buildHealth({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID }));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(
      await screen.findByRole('button', { name: 'Try again: What is available now' })
    ).toBeOnTheScreen();
    expect(
      await screen.findByRole('button', { name: 'Try again: Channel setup readiness' })
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(screen.queryByTestId('overview-refused')).toBeNull();
  });

  it('rejects a body outside the contract rather than rendering it', async () => {
    replies[READINESS_URL] = () => Response.json({ ...buildHealth(), overall: 'ready' });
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
