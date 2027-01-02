import {
  ApiClientProvider,
  createApiClient,
  type ApiClient,
  type ApiAuthOptions,
} from '@repo/api-client';
import { WorkspaceRole, type Permission } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, AppState, Dimensions } from 'react-native';

import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { installFakeBrowser } from '../utils/fakeBrowser';

import { MEMBER_MANAGEMENT_QUERY_KEY, MEMBERS_COPY } from '@/workspaceMembers/constants';
import {
  MembersRouteScreen,
  type StagedTeamRoleAdmission,
} from '@/workspaceMembers/membersRouteScreen';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

const WORKSPACE_A = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const WORKSPACE_B = '7b1e5a2c-3d4f-4e6a-8b9c-0d1e2f3a4b5c';
const SELF_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const AGENT_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const MEMBERS_VIEW: Permission[] = ['members.view'];

type TestSession = {
  isRefetching?: boolean;
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  error: Error | null;
};
type TestSelection = {
  selectedWorkspace: { id: string; permissions: Permission[] } | null;
  isSelectionReady: boolean;
};

const clients = new Set<QueryClient>();
afterEach(() => {
  clients.forEach((client) => client.clear());
  clients.clear();
});
// Existing mounted synthetic route tests explicitly supply a foreground/focused connection proof.
const mockNativeConnection = { getSnapshot: () => 1, subscribe: () => () => undefined };
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeConnection,
}));
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
}));
const mockPressHandlers = new Map<string, () => void>();
let mockSession: TestSession;
let mockSelection: TestSelection;
let mockSelectionController = createWorkspaceSelectionProof();
const mockAtomListeners = new Set<() => void>();
const mockReadSession = () => ({ ...mockSession, isRefetching: mockSession.isRefetching ?? false });

// The auth client wraps the ESM-only Better Auth SDK, which Jest does not transform.
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockReadSession(),
    $store: {
      atoms: {
        session: {
          get: () => mockReadSession(),
          listen: (notify: () => void) => {
            mockAtomListeners.add(notify);
            return () => mockAtomListeners.delete(notify);
          },
        },
      },
    },
  },
}));
// Records each button's latest press handler so a test can call one a stale render still holds.
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.onPress) mockPressHandlers.set(props.label, props.onPress);
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ ...mockSelection, selectionProof: mockSelectionController.proof }),
}));

type RosterAnswer = () => Response | Promise<Response>;
type FetchCall = [RequestInfo | URL, RequestInit?];

/** A roster body for one workspace; every name is synthetic and says which workspace it belongs to. */
function rosterBody(
  workspaceId: string,
  options: { ownerName?: string; writesEnabled?: boolean } = {}
) {
  const writesEnabled = options.writesEnabled ?? true;
  return {
    workspaceId,
    currentMemberId: SELF_ID,
    writesEnabled,
    members: [
      {
        id: SELF_ID,
        displayName: options.ownerName ?? 'Synthetic Owner',
        role: WorkspaceRole.OWNER,
        joinedAt: '2026-11-01T10:00:00.000Z',
        version: '10',
        isCurrent: true,
        assignableRoles: writesEnabled ? [WorkspaceRole.ADMIN] : [],
        canRemove: writesEnabled,
      },
      {
        id: AGENT_ID,
        displayName: 'Synthetic Agent',
        role: WorkspaceRole.AGENT,
        joinedAt: '2026-12-01T10:00:00.000Z',
        version: '20',
        isCurrent: false,
        assignableRoles: writesEnabled ? [WorkspaceRole.MODERATOR] : [],
        canRemove: writesEnabled,
      },
    ],
  };
}

const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });

/** A promise the test settles by hand, to hold a request open. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A fetch mock that answers each workspace's roster from its own handler and every write from `write`. */
function createServer(
  rosters: Record<string, RosterAnswer>,
  write: () => Response | Promise<Response> = () => Response.json({}, { status: 500 })
) {
  const fetchMock = jest.fn<Promise<Response>, FetchCall>(async (input) => {
    const url = String(input);
    const capability = /\/api\/workspaces\/([^/]+)\/write-capabilities$/.exec(url);
    if (capability)
      return Response.json({
        workspaceId: capability[1],
        memberId: SELF_ID,
        currency: 'INR',
        permissions: mockSelection.selectedWorkspace?.permissions ?? [],
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    const match = /\/api\/workspaces\/([^/]+)\/members\/management$/.exec(url);
    if (match) {
      const answer = rosters[match[1]!];
      return answer ? answer() : refusal(404, 'workspace_not_found');
    }
    return write();
  });
  const rosterReads = () =>
    fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/members/management'));
  const writes = () =>
    fetchMock.mock.calls.filter(
      ([input]) =>
        !String(input).endsWith('/members/management') &&
        !String(input).endsWith('/write-capabilities')
    );
  return { fetchMock, rosterReads, writes };
}

/** Renders the real route screen against the mocked session and selection, and returns ways to re-render it. */
async function renderRoute(
  fetchMock: jest.Mock<Promise<Response>, FetchCall>,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  options: { roleStage?: StagedTeamRoleAdmission; auth?: ApiAuthOptions } = {}
) {
  clients.add(queryClient);
  const storage = { read: async () => null, write: async () => undefined };
  let client: ApiClient = createApiClient('http://api.test', {
    fetch: fetchMock,
    ...(options.auth ? { auth: options.auth } : {}),
  });
  const root = createRootSessionProofFixture(mockReadSession);
  const updateProof = () => {
    root.notify();
    mockAtomListeners.forEach((notify) => notify());
    const selection = mockSelection.selectedWorkspace;
    const session = mockReadSession();
    const data = session.data;
    if (
      !mockSelection.isSelectionReady ||
      !selection ||
      !data?.session.id ||
      data.user.id !== data.session.userId ||
      session.isPending ||
      session.isRefetching ||
      session.error
    ) {
      mockSelectionController.retire();
      return;
    }
    const current = mockSelectionController.proof.getSnapshot();
    const fingerprint = selection.permissions.slice().sort().join(',');
    if (
      current?.workspaceId !== selection.id ||
      current.permissionFingerprint !== fingerprint ||
      current.authority?.client !== client ||
      current.authority.userId !== data.user.id ||
      current.authority.sessionId !== data.session.id
    ) {
      mockSelectionController.commit(selection.id, fingerprint, {
        client,
        userId: data.user.id,
        sessionId: data.session.id,
      });
    }
  };
  updateProof();
  const tree = () => (
    <ThemeModeProvider storage={storage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <root.Wrapper>
            <MembersRouteScreen roleStage={options.roleStage} />
          </root.Wrapper>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  const view = await render(tree());
  return {
    queryClient,
    rerender: async () => {
      await act(async () => {
        updateProof();
      });
      await view.rerender(tree());
    },
    replaceClient: async () => {
      client = createApiClient('http://api.test', {
        fetch: fetchMock,
        ...(options.auth ? { auth: options.auth } : {}),
      });
      await act(async () => {
        updateProof();
      });
      await view.rerender(tree());
    },
    unmount: () => view.unmount(),
  };
}

/** The roster queries that still hold an answer; an empty, disabled observer shell holds no names. */
function rosterDataInCache(queryClient: QueryClient) {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: [MEMBER_MANAGEMENT_QUERY_KEY] })
    .filter((query) => query.state.data !== undefined);
}

/** Returns the press handler the named button was last rendered with, the way a stale render would retain it. */
function retainedPress(label: string): () => void {
  const handler = mockPressHandlers.get(label);
  if (!handler) {
    throw new Error(`No button rendered with the label ${label}`);
  }
  return handler;
}

let browser: ReturnType<typeof installFakeBrowser> | undefined;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
function goWeb() {
  browser = installFakeBrowser();
  Object.assign(document, { visibilityState: 'visible', hasFocus: () => true });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
}
afterEach(() => {
  browser?.restore();
  browser = undefined;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
});

beforeEach(() => {
  AppState.currentState = 'active';
  mockPressHandlers.clear();
  mockSelectionController = createWorkspaceSelectionProof();
  mockAtomListeners.clear();
  mockSession = {
    data: { user: { id: 'user-1' }, session: { id: 'session-1', userId: 'user-1' } },
    isPending: false,
    error: null,
  };
  mockSelection = {
    selectedWorkspace: { id: WORKSPACE_A, permissions: MEMBERS_VIEW },
    isSelectionReady: true,
  };
});

describe('MembersRouteScreen', () => {
  it('reads the team of the workspace the shell selected, uncached', async () => {
    const { fetchMock, rosterReads } = createServer({
      [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)),
    });
    await renderRoute(fetchMock);

    expect(await screen.findByText(/Synthetic Owner/)).toBeOnTheScreen();
    expect(String(rosterReads()[0]![0])).toBe(
      `http://api.test/api/workspaces/${WORKSPACE_A}/members/management`
    );
    expect(rosterReads()[0]![1]?.cache).toBe('no-store');
    expect(new Headers(rosterReads()[0]![1]?.headers).get('X-Expected-Member-Id')).toBe(SELF_ID);
  });

  it('never renders a roster returned for a different member under otherwise identical session and workspace', async () => {
    const { fetchMock, writes } = createServer({
      [WORKSPACE_A]: () => Response.json({ ...rosterBody(WORKSPACE_A), currentMemberId: AGENT_ID }),
    });
    await renderRoute(fetchMock);
    expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
    expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    expect(writes()).toHaveLength(0);
  });

  describe('asks for nothing until the authorization is settled', () => {
    it.each([
      [
        'no workspace is selected',
        () => (mockSelection = { selectedWorkspace: null, isSelectionReady: true }),
      ],
      [
        'the session is still loading',
        () => (mockSession = { data: null, isPending: true, error: null }),
      ],
      [
        'the session has no id yet',
        () =>
          (mockSession = {
            data: { user: { id: 'user-1' }, session: { id: '', userId: 'user-1' } },
            isPending: false,
            error: null,
          }),
      ],
      [
        'the session belongs to a different user than the one it reports',
        () =>
          (mockSession = {
            data: { user: { id: 'user-1' }, session: { id: 'session-1', userId: 'user-2' } },
            isPending: false,
            error: null,
          }),
      ],
      [
        'the session carries no user id',
        () =>
          (mockSession = {
            data: { user: { id: 'user-1' }, session: { id: 'session-1', userId: '' } },
            isPending: false,
            error: null,
          }),
      ],
      [
        'the workspace selection is not settled',
        () => (mockSelection = { ...mockSelection, isSelectionReady: false }),
      ],
      [
        'the session has an error',
        () => (mockSession = { ...mockSession, error: new Error('session failed') }),
      ],
    ])('while %s', async (_name, setup) => {
      setup();
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)),
      });
      await renderRoute(fetchMock);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    });
  });

  it('shows the denied state, and asks for nothing, without the members.view permission', async () => {
    mockSelection = {
      selectedWorkspace: { id: WORKSPACE_A, permissions: ['products.read'] },
      isSelectionReady: true,
    };
    const { fetchMock } = createServer({
      [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)),
    });
    await renderRoute(fetchMock);

    expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe('stale and late answers', () => {
    it('never shows another workspace’s roster that arrives late, and is not latched by its refusal', async () => {
      const slowA = deferred<Response>();
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => slowA.promise,
        [WORKSPACE_B]: () =>
          Response.json(rosterBody(WORKSPACE_B, { ownerName: 'Synthetic Owner B' })),
      });
      const route = await renderRoute(fetchMock);
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([input]) => String(input).endsWith('/members/management'))
        ).toBe(true)
      );

      mockSelection = {
        selectedWorkspace: { id: WORKSPACE_B, permissions: MEMBERS_VIEW },
        isSelectionReady: true,
      };
      await route.rerender();
      expect(await screen.findByText(/Synthetic Owner B/)).toBeOnTheScreen();

      await act(async () => {
        slowA.resolve(Response.json(rosterBody(WORKSPACE_A, { ownerName: 'Synthetic Owner A' })));
      });
      expect(screen.queryByText(/Synthetic Owner A/)).not.toBeOnTheScreen();
      expect(screen.getByText(/Synthetic Owner B/)).toBeOnTheScreen();
    });

    it('a late refusal of a retired scope does not deny the new scope', async () => {
      const slowA = deferred<Response>();
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => slowA.promise,
        [WORKSPACE_B]: () => Response.json(rosterBody(WORKSPACE_B)),
      });
      const route = await renderRoute(fetchMock);
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([input]) => String(input).endsWith('/members/management'))
        ).toBe(true)
      );
      mockSelection = {
        selectedWorkspace: { id: WORKSPACE_B, permissions: MEMBERS_VIEW },
        isSelectionReady: true,
      };
      await route.rerender();
      await screen.findByText(/Synthetic Owner/);

      await act(async () => {
        slowA.resolve(refusal(404, 'workspace_not_found'));
      });
      expect(screen.queryByText(MEMBERS_COPY.deniedTitle)).not.toBeOnTheScreen();
      expect(screen.getByText(/Synthetic Owner/)).toBeOnTheScreen();
    });

    it.each([
      [
        'session',
        () =>
          (mockSession = {
            ...mockSession,
            data: { user: { id: 'user-1' }, session: { id: 'session-2', userId: 'user-1' } },
          }),
      ],
      [
        'user',
        () =>
          (mockSession = {
            ...mockSession,
            data: { user: { id: 'user-2' }, session: { id: 'session-1', userId: 'user-2' } },
          }),
      ],
      [
        'permissions',
        () =>
          (mockSelection = {
            ...mockSelection,
            selectedWorkspace: {
              id: WORKSPACE_A,
              permissions: ['members.view', 'members.manage'] as Permission[],
            },
          }),
      ],
    ])('drops the shown roster and asks again when the %s changes', async (_name, change) => {
      const second = deferred<Response>();
      let reads = 0;
      const { fetchMock, rosterReads } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          return reads === 1 ? Response.json(rosterBody(WORKSPACE_A)) : second.promise;
        },
      });
      const route = await renderRoute(fetchMock);
      await screen.findByText(/Synthetic Owner/);

      change();
      await route.rerender();

      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      expect(screen.getAllByLabelText(MEMBERS_COPY.loadingLabel).length).toBeGreaterThan(0);
      await waitFor(() => expect(rosterReads()).toHaveLength(2));
      await act(async () => {
        second.resolve(
          Response.json(rosterBody(WORKSPACE_A, { ownerName: 'Synthetic Owner Again' }))
        );
      });
      expect(await screen.findByText(/Synthetic Owner Again/)).toBeOnTheScreen();
    });

    it('asks again, with nothing shown meanwhile, when the API client is replaced', async () => {
      const second = deferred<Response>();
      let reads = 0;
      const { fetchMock, rosterReads } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          return reads === 1 ? Response.json(rosterBody(WORKSPACE_A)) : second.promise;
        },
      });
      const route = await renderRoute(fetchMock);
      await screen.findByText(/Synthetic Owner/);

      await route.replaceClient();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      await waitFor(() => expect(rosterReads()).toHaveLength(2));
    });

    it('hides the roster during an outage of readiness and shows it again only from a new read', async () => {
      const second = deferred<Response>();
      let reads = 0;
      const { fetchMock, rosterReads } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          return reads === 1 ? Response.json(rosterBody(WORKSPACE_A)) : second.promise;
        },
      });
      const route = await renderRoute(fetchMock);
      await screen.findByText(/Synthetic Owner/);

      mockSelection = { ...mockSelection, isSelectionReady: false };
      await route.rerender();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      expect(rosterReads()).toHaveLength(1);

      mockSelection = { ...mockSelection, isSelectionReady: true };
      await route.rerender();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      await waitFor(() => expect(rosterReads()).toHaveLength(2));
      await act(async () => {
        second.resolve(
          Response.json(rosterBody(WORKSPACE_A, { ownerName: 'Synthetic Owner Fresh' }))
        );
      });
      expect(await screen.findByText(/Synthetic Owner Fresh/)).toBeOnTheScreen();
    });

    it('latches a late refusal from a request that was retired inside the same visit', async () => {
      const slow = deferred<Response>();
      let reads = 0;
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          return reads === 1 ? slow.promise : Response.json(rosterBody(WORKSPACE_A));
        },
      });
      const route = await renderRoute(fetchMock);
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([input]) => String(input).endsWith('/members/management'))
        ).toBe(true)
      );

      mockSelection = { ...mockSelection, isSelectionReady: false };
      await route.rerender();
      mockSelection = { ...mockSelection, isSelectionReady: true };
      await route.rerender();
      expect(await screen.findByText(/Synthetic Owner/)).toBeOnTheScreen();

      await act(async () => {
        slow.resolve(refusal(404, 'workspace_not_found'));
      });
      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    });
  });

  describe('refusals', () => {
    it.each([401, 403, 404])(
      'latches a %s: denied state, no names, workspaces reloaded',
      async (status) => {
        const { fetchMock, rosterReads } = createServer({
          [WORKSPACE_A]: () => refusal(status, 'workspace_not_found'),
        });
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
        const route = await renderRoute(fetchMock, queryClient);

        expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
        await route.rerender();
        expect(rosterReads()).toHaveLength(1);
        expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKSPACES_QUERY_KEY });
      }
    );

    it('closes an open confirmation and drops the roster when a later read is refused', async () => {
      let reads = 0;
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          return reads === 1
            ? Response.json(rosterBody(WORKSPACE_A))
            : refusal(404, 'workspace_not_found');
        },
      });
      const route = await renderRoute(fetchMock);
      await screen.findByText(/Synthetic Owner/);

      await route.queryClient.invalidateQueries({ queryKey: [MEMBER_MANAGEMENT_QUERY_KEY] });
      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      expect(rosterDataInCache(route.queryClient)).toHaveLength(0);
    });

    it('shows no stale names while a reload is pending or after it fails, and recovers with a fresh read', async () => {
      let reads = 0;
      const reload = deferred<Response>();
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => {
          reads += 1;
          if (reads === 1) return Response.json(rosterBody(WORKSPACE_A));
          if (reads === 2) return reload.promise;
          return Response.json(rosterBody(WORKSPACE_A, { ownerName: 'Synthetic Owner Fresh' }));
        },
      });
      const route = await renderRoute(fetchMock);
      await screen.findByText(/Synthetic Owner/);

      const refetch = route.queryClient.invalidateQueries({
        queryKey: [MEMBER_MANAGEMENT_QUERY_KEY],
      });
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen());
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();

      await act(async () => {
        reload.resolve(refusal(500, 'internal_error'));
        await refetch;
      });
      expect(await screen.findByText(MEMBERS_COPY.loadFailed)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();

      await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.retry }));
      expect(await screen.findByText(/Synthetic Owner Fresh/)).toBeOnTheScreen();
    });
  });

  describe('gate off', () => {
    it('shows the team with no assign, remove or leave control and says changes are not available', async () => {
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A, { writesEnabled: false })),
      });
      await renderRoute(fetchMock);

      expect(await screen.findByText(/Synthetic Agent/)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: MEMBERS_COPY.leave })).not.toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    });

    it('refuses a body that offers changes while writes are off, instead of showing or guessing controls', async () => {
      const lying = rosterBody(WORKSPACE_A, { writesEnabled: true });
      const { fetchMock, writes } = createServer({
        [WORKSPACE_A]: () => Response.json({ ...lying, writesEnabled: false }),
      });
      await renderRoute(fetchMock);

      expect(await screen.findByText(MEMBERS_COPY.networkFailed)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
      expect(writes()).toHaveLength(0);
    });

    it('refuses a roster that names another workspace', async () => {
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_B)),
      });
      await renderRoute(fetchMock);

      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    });
  });

  describe('retained confirm callbacks on the existing browser route', () => {
    beforeEach(goWeb);
    /** Opens the role-change confirmation and returns the confirm handler that render retained. */
    async function openConfirmation(
      afterFirstRead?: RosterAnswer,
      options: { write?: () => Response | Promise<Response>; queryClient?: QueryClient } = {}
    ) {
      let reads = 0;
      const { fetchMock, writes } = createServer(
        {
          [WORKSPACE_A]: () => {
            reads += 1;
            return reads > 1 && afterFirstRead
              ? afterFirstRead()
              : Response.json(rosterBody(WORKSPACE_A));
          },
        },
        options.write ?? (() => Response.json({}, { status: 500 }))
      );
      const route = await renderRoute(fetchMock, options.queryClient);
      await fireEvent.press(
        await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
      );
      await screen.findByText(MEMBERS_COPY.roleChangeTitle);
      return {
        route,
        writes,
        rosterReads: () => reads,
        confirm: retainedPress(MEMBERS_COPY.roleChangeConfirm),
      };
    }

    /** Asserts that no name, role control or confirmation from an earlier roster is on screen. */
    function expectNothingPrivateShown() {
      expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Make / })).not.toBeOnTheScreen();
      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();
    }

    it('hides names, roles and the confirmation while the session revalidates, and an old confirm sends nothing then or after the fresh roster', async () => {
      const { route, writes, rosterReads, confirm } = await openConfirmation();

      mockSession = { ...mockSession, isRefetching: true };
      await route.rerender();
      expectNothingPrivateShown();
      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);

      mockSession = { ...mockSession, isRefetching: false };
      await route.rerender();
      expect(await screen.findByText(/Synthetic Agent/)).toBeOnTheScreen();
      expect(rosterReads()).toBe(2);
      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();
      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);
    });

    it('shows nothing from the old roster while it reloads and sends nothing from an old confirm after an identical roster returns', async () => {
      const reload = deferred<Response>();
      const { route, writes, confirm } = await openConfirmation(() => reload.promise);

      const refetch = route.queryClient.invalidateQueries({
        queryKey: [MEMBER_MANAGEMENT_QUERY_KEY],
      });
      await waitFor(expectNothingPrivateShown);
      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);

      await act(async () => {
        reload.resolve(Response.json(rosterBody(WORKSPACE_A)));
        await refetch;
      });
      expect(await screen.findByText(/Synthetic Agent/)).toBeOnTheScreen();
      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();
      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);
    });

    describe('a late answer to a change', () => {
      const changed = () =>
        Response.json({
          member: { id: AGENT_ID, role: WorkspaceRole.MODERATOR, version: '21' },
          previousRole: WorkspaceRole.AGENT,
          replayed: false,
        });

      /** Sends the confirmed change with its answer held open, and returns what the test needs to check afterwards. */
      async function sendHeldChange() {
        const answer = deferred<Response>();
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
        const opened = await openConfirmation(undefined, {
          write: () => answer.promise,
          queryClient,
        });
        await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.roleChangeConfirm }));
        await waitFor(() => expect(opened.writes()).toHaveLength(1));
        invalidate.mockClear();
        return { ...opened, answer, invalidate };
      }

      const reloadedAnything = (invalidate: jest.SpyInstance) =>
        invalidate.mock.calls.some(([filters]) => {
          const key = (filters as { queryKey: readonly unknown[] }).queryKey;
          return key[0] === MEMBER_MANAGEMENT_QUERY_KEY || key[0] === WORKSPACES_QUERY_KEY;
        });

      it('reloads nothing once readiness is lost before it arrives', async () => {
        const { route, answer, invalidate, rosterReads } = await sendHeldChange();
        mockSession = { ...mockSession, isRefetching: true };
        await route.rerender();

        await act(async () => {
          answer.resolve(changed());
        });
        expect(reloadedAnything(invalidate)).toBe(false);
        expect(rosterReads()).toBe(1);
        expectNothingPrivateShown();
        expect(screen.queryByText(MEMBERS_COPY.roleChanged)).not.toBeOnTheScreen();
      });

      it('reloads nothing once the screen is gone before it arrives', async () => {
        const { route, answer, invalidate, rosterReads } = await sendHeldChange();
        await route.unmount();

        await act(async () => {
          answer.resolve(changed());
        });
        expect(reloadedAnything(invalidate)).toBe(false);
        expect(rosterReads()).toBe(1);
      });

      it('reloads nothing for a late out-of-date refusal after readiness is lost', async () => {
        const { route, answer, invalidate, rosterReads } = await sendHeldChange();
        mockSession = { ...mockSession, isRefetching: true };
        await route.rerender();

        await act(async () => {
          answer.resolve(refusal(409, 'member_version_conflict'));
        });
        expect(reloadedAnything(invalidate)).toBe(false);
        expect(rosterReads()).toBe(1);
      });

      it('still reloads the roster when it arrives while the visit is ready', async () => {
        const { answer, invalidate } = await sendHeldChange();

        await act(async () => {
          answer.resolve(changed());
        });
        await waitFor(() => expect(reloadedAnything(invalidate)).toBe(true));
      });
    });

    it('retires a confirmation synchronously through selection A→unavailable→A before React commits', async () => {
      const { writes } = await openConfirmation();
      const confirm = retainedPress(MEMBERS_COPY.roleChangeConfirm);
      const receipt = mockSelectionController.proof.getSnapshot()!;
      await act(async () => {
        mockSelectionController.retire();
        mockSelectionController.commit(
          receipt.workspaceId,
          receipt.permissionFingerprint,
          receipt.authority
        );
        confirm();
      });
      expect(writes()).toHaveLength(0);
      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();
    });

    it('does not permit two synchronous confirmations to send two requests', async () => {
      const held = deferred<Response>();
      const { writes } = await openConfirmation(undefined, { write: () => held.promise });
      const confirm = retainedPress(MEMBERS_COPY.roleChangeConfirm);
      await act(async () => {
        confirm();
        confirm();
      });
      await waitFor(() => expect(writes()).toHaveLength(1));
      expect(new Headers(writes()[0]![1]?.headers).get('X-Expected-Member-Id')).toBe(SELF_ID);
      await act(async () => {
        held.resolve(refusal(409, 'member_version_conflict'));
      });
    });

    it('sends nothing from a confirm handler retained across a refusal', async () => {
      const { route, writes, confirm } = await openConfirmation(() =>
        refusal(404, 'workspace_not_found')
      );
      await route.queryClient.invalidateQueries({ queryKey: [MEMBER_MANAGEMENT_QUERY_KEY] });
      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();

      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);
    });

    it('sends nothing from a confirm handler retained after the screen unmounted', async () => {
      const { route, writes, confirm } = await openConfirmation();
      await route.unmount();

      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);
    });

    it('sends nothing from a confirm handler retained after the scope changed', async () => {
      const { route, writes, confirm } = await openConfirmation();
      mockSession = {
        ...mockSession,
        data: { user: { id: 'user-1' }, session: { id: 'session-2', userId: 'user-1' } },
      };
      await route.rerender();

      await act(async () => {
        confirm();
      });
      expect(writes()).toHaveLength(0);
    });

    it('closes the confirmation when readiness is lost, so it cannot be confirmed from a stale roster', async () => {
      const { route, writes } = await openConfirmation();
      mockSelection = { ...mockSelection, isSelectionReady: false };
      await route.rerender();

      expect(screen.queryByText(MEMBERS_COPY.roleChangeTitle)).not.toBeOnTheScreen();
      expect(writes()).toHaveLength(0);
    });
  });

  it('keeps no private roster in the cache once the screen is gone', async () => {
    const { fetchMock } = createServer({
      [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)),
    });
    const route = await renderRoute(fetchMock);
    await screen.findByText(/Synthetic Owner/);
    expect(
      route.queryClient.getQueryCache().findAll({ queryKey: [MEMBER_MANAGEMENT_QUERY_KEY] })
    ).toHaveLength(1);

    await route.unmount();
    expect(rosterDataInCache(route.queryClient)).toHaveLength(0);
  });
});

describe('MembersRouteScreen accessibility and responsive behaviour (synthetic, not a device or screen-reader run)', () => {
  afterEach(async () => {
    await act(async () => {
      Dimensions.set({ window: { width: 750, height: 1334, scale: 1, fontScale: 1 } });
    });
  });

  it('announces loading once, as one busy element, not once per placeholder row', async () => {
    const pending = deferred<Response>();
    const { fetchMock } = createServer({ [WORKSPACE_A]: () => pending.promise });
    await renderRoute(fetchMock);

    const bars = await screen.findAllByRole('progressbar', { name: MEMBERS_COPY.loadingLabel });
    expect(bars).toHaveLength(1);
    expect(screen.queryAllByRole('progressbar')).toHaveLength(1);
    expect(bars[0]).toBeBusy();
    expect(screen.getByRole('header', { name: MEMBERS_COPY.title })).toBeOnTheScreen();
  });

  it.each([
    ['narrow', 360],
    ['wide', 1280],
  ])(
    'reads each member as one summary with the avatar hidden on a %s screen',
    async (_name, width) => {
      Dimensions.set({ window: { width, height: 800, scale: 1, fontScale: 1 } });
      const { fetchMock } = createServer({
        [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A, { writesEnabled: false })),
      });
      await renderRoute(fetchMock);

      expect(
        await screen.findByLabelText('Synthetic Owner, You, Owner, Joined 1 Nov 2026')
      ).toBeOnTheScreen();
      expect(screen.getByLabelText(/^Synthetic Agent, Agent, Joined /)).toBeOnTheScreen();
      // The avatar is decorative here: no image element is exposed, so no name is spoken twice.
      expect(screen.queryByRole('image')).not.toBeOnTheScreen();
      expect(screen.getByRole('header', { name: MEMBERS_COPY.title })).toBeOnTheScreen();
      expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
      expect(screen.queryByRole('button')).not.toBeOnTheScreen();
    }
  );

  it('refuses a malformed empty roster without a current actor row', async () => {
    const { fetchMock } = createServer({
      [WORKSPACE_A]: () => Response.json({ ...rosterBody(WORKSPACE_A), members: [] }),
    });
    await renderRoute(fetchMock);

    expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
    expect(screen.queryByText(MEMBERS_COPY.emptyTitle)).not.toBeOnTheScreen();
    expect(screen.queryByText(MEMBERS_COPY.readOnlyHint)).not.toBeOnTheScreen();
    expect(screen.queryByText(MEMBERS_COPY.writesDisabledHint)).not.toBeOnTheScreen();
  });

  it('announces a load failure as an alert, then shows one busy loading element while it retries', async () => {
    let reads = 0;
    const retry = deferred<Response>();
    const { fetchMock, rosterReads } = createServer({
      [WORKSPACE_A]: () => {
        reads += 1;
        return reads === 1 ? refusal(500, 'internal_error') : retry.promise;
      },
    });
    await renderRoute(fetchMock);

    expect(await screen.findByRole('alert')).toHaveTextContent(MEMBERS_COPY.loadFailed);
    await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.retry }));
    await waitFor(() => expect(reads).toBe(2));

    const bars = await screen.findAllByRole('progressbar', { name: MEMBERS_COPY.loadingLabel });
    expect(bars).toHaveLength(1);
    expect(screen.queryAllByRole('progressbar')).toHaveLength(1);
    expect(bars[0]).toBeBusy();
    expect(screen.queryByRole('alert')).not.toBeOnTheScreen();
    expect(rosterReads()).toHaveLength(2);

    await act(async () => {
      retry.resolve(Response.json(rosterBody(WORKSPACE_A, { writesEnabled: false })));
    });
    expect(await screen.findByText(/Synthetic Owner/)).toBeOnTheScreen();
  });

  it('keeps the same heading element mounted from error through reload to roster, and announces the reload', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation();
    let reads = 0;
    const reload = deferred<Response>();
    const { fetchMock } = createServer({
      [WORKSPACE_A]: () => {
        reads += 1;
        return reads === 1 ? refusal(500, 'internal_error') : reload.promise;
      },
    });
    await renderRoute(fetchMock);
    await screen.findByRole('alert');
    const headingBox = () => screen.getByRole('header', { name: MEMBERS_COPY.title }).parent;
    expect(headingBox()?.props.tabIndex).toBe(-1);
    // A marker on the rendered host node survives only while that same element stays mounted.
    const marker = headingBox() as unknown as { instance: Record<string, unknown> };
    marker.instance.mountedBefore = true;

    await fireEvent.press(screen.getByRole('button', { name: MEMBERS_COPY.retry }));
    expect(announce).toHaveBeenCalledWith(MEMBERS_COPY.loadingLabel);
    expect(await screen.findByRole('progressbar', { name: MEMBERS_COPY.loadingLabel })).toBeBusy();
    expect(
      (headingBox() as unknown as { instance: Record<string, unknown> }).instance.mountedBefore
    ).toBe(true);

    await act(async () => {
      reload.resolve(Response.json(rosterBody(WORKSPACE_A, { writesEnabled: false })));
    });
    await screen.findByText(/Synthetic Owner/);
    expect(
      (headingBox() as unknown as { instance: Record<string, unknown> }).instance.mountedBefore
    ).toBe(true);
    expect(headingBox()?.props.tabIndex).toBe(-1);
    announce.mockRestore();
  });

  it('announces the denied state without naming anyone and shows no controls', async () => {
    const { fetchMock } = createServer({
      [WORKSPACE_A]: () => refusal(403, 'forbidden'),
    });
    await renderRoute(fetchMock);

    expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
    expect(screen.queryByText(/Synthetic/)).not.toBeOnTheScreen();
    expect(screen.queryByRole('button')).not.toBeOnTheScreen();
  });

  it('marks the result notice as a polite live region (prop only) after a browser change', async () => {
    goWeb();
    const { fetchMock } = createServer(
      { [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) },
      () =>
        Response.json({
          member: { id: AGENT_ID, role: WorkspaceRole.MODERATOR, version: '21' },
          previousRole: WorkspaceRole.AGENT,
          replayed: false,
        })
    );
    await renderRoute(fetchMock);
    await fireEvent.press(
      await screen.findByRole('button', { name: 'Make Synthetic Agent Moderator' })
    );
    await fireEvent.press(
      await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
    );

    const notice = await screen.findByText(MEMBERS_COPY.roleChanged);
    let node = notice.parent;
    while (node && node.props.accessibilityLiveRegion === undefined) node = node.parent;
    expect(node?.props.accessibilityLiveRegion).toBe('polite');
  });
});

describe('explicit staged role-only mounted Team route', () => {
  function stage(initial: number | null = 1) {
    let generation = initial;
    const listeners = new Set<() => void>();
    return {
      proof: {
        getSnapshot: () => generation,
        subscribe: (notify: () => void) => {
          listeners.add(notify);
          return () => listeners.delete(notify);
        },
      },
      publish(value: number | null) {
        generation = value;
        for (const notify of [...listeners]) notify();
      },
    };
  }

  function authorize() {
    mockSelection = {
      selectedWorkspace: { id: WORKSPACE_A, permissions: ['members.view', 'members.manage'] },
      isSelectionReady: true,
    };
  }

  const memberResponse = () => ({
    member: { id: AGENT_ID, role: WorkspaceRole.MODERATOR, version: '21' },
    previousRole: WorkspaceRole.AGENT,
    replayed: false,
  });

  async function confirm() {
    await fireEvent.press(await screen.findByLabelText('Make Synthetic Agent Moderator'));
    await fireEvent.press(
      await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
    );
  }

  it('makes a reviewed versioned role change through one fresh capability and exact cookie/member, never removal or ownership', async () => {
    authorize();
    const admission = stage();
    let changed = false;
    const server = createServer(
      {
        [WORKSPACE_A]: () => {
          const body = rosterBody(WORKSPACE_A);
          body.members[1]!.assignableRoles.push(WorkspaceRole.OWNER);
          if (changed) {
            body.members[1]!.role = WorkspaceRole.MODERATOR;
            body.members[1]!.version = '21';
          }
          return Response.json(body);
        },
      },
      () => {
        changed = true;
        return Response.json(memberResponse());
      }
    );
    await renderRoute(server.fetchMock, undefined, {
      roleStage: admission.proof,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => 'synthetic=native',
        captureRequestCurrent: () => () => true,
      },
    });
    await screen.findByLabelText('Make Synthetic Agent Moderator');
    expect(screen.queryByLabelText('Make Synthetic Owner Admin')).toBeNull();
    expect(screen.queryByLabelText('Make Synthetic Agent Owner')).toBeNull();
    expect(screen.queryByLabelText('Remove Synthetic Agent')).toBeNull();
    expect(screen.queryByRole('button', { name: MEMBERS_COPY.leave })).toBeNull();
    const capabilities = () =>
      server.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/write-capabilities'));
    expect(capabilities()).toHaveLength(1);
    await confirm();
    expect(await screen.findByText(MEMBERS_COPY.roleChanged)).toBeOnTheScreen();
    expect(capabilities()).toHaveLength(2);
    expect(server.writes()).toHaveLength(1);
    const [url, init] = server.writes()[0]!;
    expect(String(url)).toBe(
      'http://api.test/api/workspaces/' + WORKSPACE_A + '/members/' + AGENT_ID
    );
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(String(init?.body))).toEqual({
      role: WorkspaceRole.MODERATOR,
      expectedVersion: '20',
    });
    const headers = new Headers(init?.headers);
    expect(headers.get('X-Expected-Member-Id')).toBe(SELF_ID);
    expect(headers.get('cookie')).toBe('synthetic=native');
    expect(headers.get('Idempotency-Key')).toBeTruthy();
    expect(init?.cache).toBe('no-store');
  });

  it('keeps a positive legacy roster read-only when explicit staged admission is closed', async () => {
    authorize();
    const admission = stage(null);
    const server = createServer({ [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) });
    await renderRoute(server.fetchMock, undefined, { roleStage: admission.proof });
    expect(await screen.findByText(/Synthetic Owner/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Make Synthetic Agent Moderator')).toBeNull();
    expect(server.writes()).toHaveLength(0);
  });

  it('retires a retained confirm across same-turn admission ABA before any fresh capability or write', async () => {
    authorize();
    const admission = stage();
    const server = createServer({ [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) });
    await renderRoute(server.fetchMock, undefined, { roleStage: admission.proof });
    await fireEvent.press(await screen.findByLabelText('Make Synthetic Agent Moderator'));
    const press = retainedPress(MEMBERS_COPY.roleChangeConfirm);
    await act(async () => {
      admission.publish(null);
      admission.publish(2);
      press();
    });
    expect(server.writes()).toHaveLength(0);
    expect(
      server.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/write-capabilities'))
    ).toHaveLength(1);
  });

  it('retires held native PATCH credentials across admission ABA without a network write', async () => {
    authorize();
    const admission = stage();
    const server = createServer({ [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) });
    let reads = 0,
      holdAt = -1;
    const cookie = deferred<string>();
    const entered = deferred<void>();
    await renderRoute(server.fetchMock, undefined, {
      roleStage: admission.proof,
      auth: {
        usesBrowserCookies: false,
        getCookie: () => {
          reads++;
          if (reads === holdAt) {
            entered.resolve();
            return cookie.promise;
          }
          return 'synthetic=native';
        },
        captureRequestCurrent: () => () => true,
      },
    });
    await fireEvent.press(await screen.findByLabelText('Make Synthetic Agent Moderator'));
    holdAt = reads + 2;
    const press = fireEvent.press(
      await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
    );
    await entered.promise;
    await act(async () => {
      admission.publish(null);
      admission.publish(2);
      cookie.resolve('synthetic=native');
    });
    await press;
    expect(server.writes()).toHaveLength(0);
    expect(screen.queryByText(MEMBERS_COPY.roleChanged)).toBeNull();
  });

  it('refuses fresh same-workspace member replacement before PATCH and hides the old private roster', async () => {
    authorize();
    const admission = stage();
    const server = createServer({ [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) });
    let reads = 0;
    const fetchMock = jest.fn<Promise<Response>, FetchCall>(async (input, init) => {
      const response = await server.fetchMock(input, init);
      if (String(input).endsWith('/write-capabilities') && ++reads === 2) {
        return Response.json({ ...(await response.json()), memberId: AGENT_ID });
      }
      return response;
    });
    await renderRoute(fetchMock, undefined, { roleStage: admission.proof });
    await confirm();
    await screen.findByText(MEMBERS_COPY.deniedTitle);
    expect(screen.queryByText(/Synthetic/)).toBeNull();
    expect(server.writes()).toHaveLength(0);
  });

  it('does not replay or claim success after an absent outcome; refreshes the roster and announces uncertainty', async () => {
    authorize();
    const admission = stage();
    let changed = false;
    const server = createServer(
      {
        [WORKSPACE_A]: () => {
          const body = rosterBody(WORKSPACE_A);
          if (changed) {
            body.members[1]!.role = WorkspaceRole.MODERATOR;
            body.members[1]!.version = '21';
          }
          return Response.json(body);
        },
      },
      () => {
        changed = true;
        throw new Error('TEST ONLY lost response');
      }
    );
    await renderRoute(server.fetchMock, undefined, { roleStage: admission.proof });
    await confirm();
    await screen.findByText(MEMBERS_COPY.roleOutcomeUnknown);
    expect(screen.queryByText(MEMBERS_COPY.roleChanged)).toBeNull();
    expect(server.writes()).toHaveLength(1);
    expect(server.rosterReads().length).toBeGreaterThanOrEqual(2);
  });

  it('uses the same staged versioned path with browser-managed cookies and no native cookie fallback', async () => {
    authorize();
    goWeb();
    const admission = stage();
    const server = createServer(
      { [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) },
      () => Response.json(memberResponse())
    );
    await renderRoute(server.fetchMock, undefined, {
      roleStage: admission.proof,
      auth: {
        usesBrowserCookies: true,
        getCookie: () => {
          throw new Error('Browser must not read a native cookie');
        },
        captureRequestCurrent: () => () => true,
      },
    });
    await confirm();
    await screen.findByText(MEMBERS_COPY.roleChanged);
    expect(server.writes()).toHaveLength(1);
    expect(server.writes()[0]![1]?.credentials).toBe('include');
    expect(new Headers(server.writes()[0]![1]?.headers).has('cookie')).toBe(false);
  });

  it('reports a current version conflict, refreshes, and never repeats the rejected write', async () => {
    authorize();
    const admission = stage();
    let changed = false;
    const server = createServer(
      {
        [WORKSPACE_A]: () => {
          const body = rosterBody(WORKSPACE_A);
          if (changed) {
            body.members[1]!.version = '21';
            body.members[1]!.role = WorkspaceRole.MODERATOR;
          }
          return Response.json(body);
        },
      },
      () => {
        changed = true;
        return refusal(409, 'member_version_conflict');
      }
    );
    await renderRoute(server.fetchMock, undefined, { roleStage: admission.proof });
    await confirm();
    await screen.findByText(MEMBERS_COPY.versionConflict);
    expect(screen.queryByText(MEMBERS_COPY.roleChanged)).toBeNull();
    expect(server.writes()).toHaveLength(1);
    expect(server.rosterReads().length).toBeGreaterThanOrEqual(2);
  });

  it('ignores a successful staged PATCH after the exact root/session opening has retired', async () => {
    authorize();
    const admission = stage();
    const result = deferred<Response>();
    const server = createServer(
      { [WORKSPACE_A]: () => Response.json(rosterBody(WORKSPACE_A)) },
      () => result.promise
    );
    const route = await renderRoute(server.fetchMock, undefined, { roleStage: admission.proof });
    await fireEvent.press(await screen.findByLabelText('Make Synthetic Agent Moderator'));
    const press = fireEvent.press(
      await screen.findByRole('button', { name: MEMBERS_COPY.roleChangeConfirm })
    );
    await waitFor(() => expect(server.writes()).toHaveLength(1));
    mockSession = {
      ...mockSession,
      data: { user: { id: 'user-1' }, session: { id: 'session-2', userId: 'user-1' } },
    };
    await route.rerender();
    await act(async () => result.resolve(Response.json(memberResponse())));
    await press;
    expect(screen.queryByText(MEMBERS_COPY.roleChanged)).toBeNull();
    expect(server.writes()).toHaveLength(1);
  });
});
