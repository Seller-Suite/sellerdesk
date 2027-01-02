import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole, type WorkspaceListItem } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

import SettingsRoute from '@/app/(workspace)/settings';
import MembersRoute from '@/app/(workspace)/members';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityPort, ConnectivityReading } from '@/providers/types';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { MEMBERS_COPY } from '@/workspaceMembers/constants';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMemoryStorage } from '../../utils/shellTestProviders';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1),
  otherWorkspaceId = uuid(12),
  memberId = uuid(2),
  userId = 'synthetic-user',
  sessionId = 'synthetic-session';
const mockSession = {
  data: {
    user: {
      id: userId,
      name: 'Synthetic Person',
      email: 'fixture@example.test',
      emailVerified: true,
    },
    session: { id: sessionId, userId },
  },
  isPending: false,
  isRefetching: false,
  error: null,
  refetch: jest.fn(),
};
const mockAtomListeners = new Set<() => void>();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockSession,
          listen: (notify: () => void) => {
            mockAtomListeners.add(notify);
            return () => mockAtomListeners.delete(notify);
          },
        },
      },
    },
    signOut: jest.fn(),
  },
}));
let mockFocused = true;
const mockFocusListeners = new Set<() => void>();
let mockNavigate: (href: string) => void = () => undefined;
jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: (href: string) => mockNavigate(href),
    replace: jest.fn(),
    navigate: jest.fn(),
  }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(() => {
      let cleanup: (() => void) | undefined;
      let active = false;
      const update = () => {
        if (mockFocused && !active) {
          active = true;
          cleanup = effect() ?? undefined;
        } else if (!mockFocused && active) {
          active = false;
          cleanup?.();
          cleanup = undefined;
        }
      };
      mockFocusListeners.add(update);
      update();
      return () => {
        mockFocusListeners.delete(update);
        cleanup?.();
      };
    }, [effect]),
}));
function setFocus(next: boolean) {
  mockFocused = next;
  [...mockFocusListeners].forEach((listener) => listener());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const POSITIVE = { isConnected: true, isServiceReachable: true };
let appListeners = new Set<(state: AppStateStatus) => void>();
function appState(state: AppStateStatus) {
  AppState.currentState = state;
  [...appListeners].forEach((listener) => listener(state));
}
const originalPlatform = Platform.OS;
beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'android');
  AppState.currentState = 'active';
  mockSession.data.session.id = sessionId;
  mockFocused = true;
  mockFocusListeners.clear();
  mockAtomListeners.clear();
  mockNavigate = () => undefined;
  appListeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    listener: (state: AppStateStatus) => void
  ) => {
    appListeners.add(listener);
    return {
      remove: () => {
        appListeners.delete(listener);
      },
    };
  }) as typeof AppState.addEventListener);
  onlineManager.setOnline(true);
});
afterEach(() => {
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  AppState.currentState = 'active';
  expect(Platform.OS).toBe(originalPlatform);
});
function fixture(
  role: WorkspaceRole = WorkspaceRole.OWNER,
  {
    withPort = true,
    initial = 'settings',
    cookie,
    holdRoster = false,
    writesEnabled = false,
  }: {
    withPort?: boolean;
    initial?: 'settings' | 'members';
    cookie?: () => string | Promise<string>;
    holdRoster?: boolean;
    writesEnabled?: boolean;
  } = {}
) {
  const permissions = permissionsForRole(role);
  const workspaces: WorkspaceListItem[] = [
    { id: workspaceId, name: 'Synthetic Business', timezone: 'Asia/Kolkata', role, permissions },
    { id: otherWorkspaceId, name: 'Synthetic Other', timezone: 'Asia/Kolkata', role, permissions },
  ];
  let network: ConnectivityReading = POSITIVE;
  const listeners = new Set<(value: ConnectivityReading) => void>();
  const connectivity: ConnectivityPort = {
    fetch: async () => network,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const held = deferred<Response>();
  let rosterReads = 0;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (init?.method !== 'GET') throw new Error('No writes permitted in this synthetic journey');
    expect(path).toContain(workspaceId);
    if (path.endsWith('/write-capabilities'))
      return Response.json({
        workspaceId,
        memberId,
        currency: 'INR',
        permissions,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    if (path.endsWith('/members/management')) {
      rosterReads++;
      if (holdRoster && rosterReads === 1) return held.promise;
      return Response.json({
        workspaceId,
        currentMemberId: memberId,
        writesEnabled,
        members: [
          {
            id: memberId,
            displayName: 'Synthetic Private Team Name',
            role,
            joinedAt: '2026-11-01T10:00:00.000Z',
            version: '1',
            isCurrent: true,
            assignableRoles: writesEnabled ? [WorkspaceRole.ADMIN] : [],
            canRemove: writesEnabled,
          },
        ],
      });
    }
    throw new Error('Unexpected synthetic route');
  });
  const client = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie: cookie ?? (() => 'fixture=only') },
  });
  const root = createRootSessionProofFixture(() => mockSession);
  let queryClient: QueryClient | undefined;
  let selectWorkspace: ((id: string) => void) | undefined;
  function Host() {
    const [path, setPath] = useState(initial);
    const cache = useQueryClient();
    const { selectWorkspace: choose } = useWorkspaceContext();
    useLayoutEffect(() => {
      queryClient = cache;
      selectWorkspace = choose;
      mockNavigate = (href) => {
        if (href === '/members') setPath('members');
      };
    }, [cache, choose]);
    return path === 'settings' ? <SettingsRoute /> : <MembersRoute />;
  }
  function Wrapper({ children }: PropsWithChildren) {
    const [storage] = useState(() => createMemoryStorage().storage);
    return (
      <root.Wrapper>
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          <QueryProvider userId={userId} connectivity={withPort ? connectivity : undefined}>
            <ApiClientProvider client={client}>
              <WorkspaceSelectionHostProvider sessionId={sessionId} client={client}>
                <WorkspaceProvider storage={storage} userId={userId} workspaces={workspaces}>
                  {children}
                </WorkspaceProvider>
              </WorkspaceSelectionHostProvider>
            </ApiClientProvider>
          </QueryProvider>
        </ThemeModeProvider>
      </root.Wrapper>
    );
  }
  return {
    Host,
    Wrapper,
    fetchMock,
    held,
    rosterReads: () => rosterReads,
    queryClient: () => queryClient!,
    choose(id: string) {
      selectWorkspace?.(id);
    },
    session(next: string) {
      mockSession.data.session.id = next;
      root.notify();
      [...mockAtomListeners].forEach((notify) => notify());
    },
    network(next: ConnectivityReading) {
      network = next;
      [...listeners].forEach((listener) => listener(next));
    },
  };
}
const teamRow = { name: /^Team,/ };
const businessRow = { name: /^Business settings,/ };
const rosterName = /Synthetic Private Team Name/;
async function mount(f: ReturnType<typeof fixture>) {
  return render(<f.Host />, { wrapper: f.Wrapper });
}
function rosterRequests(f: ReturnType<typeof fixture>) {
  return f.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/members/management'));
}

describe('actual native Settings → Team read-only route, synthetic provider source', () => {
  it.each([
    [WorkspaceRole.OWNER, 390],
    [WorkspaceRole.ADMIN, 1280],
    [WorkspaceRole.MODERATOR, 390],
    [WorkspaceRole.AGENT, 1280],
  ] as const)('offers only real grants and reads Team on role %s width %s', async (role, width) => {
    Dimensions.set({ window: { width, height: 900, scale: 1, fontScale: 1 } });
    const f = fixture(role);
    await mount(f);
    expect(await screen.findByRole('button', teamRow)).toBeOnTheScreen();
    expect(Boolean(screen.queryByRole('button', businessRow))).toBe(
      permissionsForRole(role).includes('workspace.settings')
    );
    await fireEvent.press(screen.getByRole('button', teamRow));
    expect(await screen.findByText(rosterName)).toBeOnTheScreen();
    expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /remove|leave|make/i })).toBeNull();
    expect(
      f.fetchMock.mock.calls.every(
        ([, init]) => init?.method === 'GET' && init.cache === 'no-store'
      )
    ).toBe(true);
    expect(new Headers(rosterRequests(f)[0]?.[1]?.headers).get('X-Expected-Member-Id')).toBe(
      memberId
    );
  });
  it('no native port never infers Team proof from default onlineManager', async () => {
    const f = fixture(WorkspaceRole.OWNER, { withPort: false });
    await mount(f);
    await screen.findByRole('button', { name: /^Account,/ });
    expect(screen.queryByRole('button', teamRow)).toBeNull();
    expect(f.fetchMock).not.toHaveBeenCalled();
  });
  it('initially unfocused Team reads nothing until actual focus', async () => {
    mockFocused = false;
    const f = fixture(WorkspaceRole.AGENT, { initial: 'members' });
    await mount(f);
    expect(f.fetchMock).not.toHaveBeenCalled();
    await act(async () => setFocus(true));
    expect(await screen.findByText(rosterName)).toBeOnTheScreen();
  });
  it('offline/unknown and background loss retire private roster and fresh recovery proves again', async () => {
    const f = fixture(WorkspaceRole.AGENT, { initial: 'members' });
    await mount(f);
    await screen.findByText(rosterName);
    await act(async () => f.network({ isConnected: true, isServiceReachable: null }));
    expect(await screen.findByText(MEMBERS_COPY.readUnavailable)).toBeOnTheScreen();
    expect(screen.queryByText(rosterName)).toBeNull();
    expect(
      f
        .queryClient()
        .getQueryCache()
        .findAll({ queryKey: ['workspace-member-management'] })
        .filter((q) => q.state.data !== undefined)
    ).toHaveLength(0);
    await act(async () => f.network(POSITIVE));
    await screen.findByText(rosterName);
    await act(async () => appState('background'));
    expect(screen.queryByText(rosterName)).toBeNull();
    await act(async () => appState('active'));
    expect(await screen.findByText(rosterName)).toBeOnTheScreen();
    expect(f.rosterReads()).toBeGreaterThanOrEqual(3);
  });
  it('native route remains read-only even if a synthetic server returns positive member-write flags', async () => {
    const f = fixture(WorkspaceRole.OWNER, { initial: 'members', writesEnabled: true });
    await mount(f);
    await screen.findByText(rosterName);
    expect(screen.queryByRole('button', { name: /remove|leave|make/i })).toBeNull();
    expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    expect(f.fetchMock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });
  it('root session ABA retires held native credentials before dispatch', async () => {
    const held = deferred<string>();
    let cookies = 0;
    const f = fixture(WorkspaceRole.AGENT, {
      initial: 'members',
      cookie: () => (++cookies === 2 ? held.promise : 'fixture=only'),
    });
    await mount(f);
    await waitFor(() => expect(cookies).toBe(2));
    expect(rosterRequests(f)).toHaveLength(0);
    await act(async () => {
      f.session('replacement-session');
      f.session(sessionId);
    });
    await screen.findByText(rosterName);
    await act(async () => held.resolve('retired=fixture'));
    expect(rosterRequests(f)).toHaveLength(1);
  });
  it('actual WorkspaceProvider A→B→A retires the pending native credential before dispatch', async () => {
    const held = deferred<string>();
    let cookies = 0;
    const f = fixture(WorkspaceRole.AGENT, {
      initial: 'members',
      cookie: () => (++cookies === 2 ? held.promise : 'fixture=only'),
    });
    await mount(f);
    await waitFor(() => expect(cookies).toBe(2));
    expect(rosterRequests(f)).toHaveLength(0);
    await act(async () => {
      f.choose(otherWorkspaceId);
      f.choose(workspaceId);
    });
    await screen.findByText(rosterName);
    await act(async () => held.resolve('retired=fixture'));
    expect(rosterRequests(f)).toHaveLength(1);
  });
  it('same-focus ABA retires held native cookie before GET, only fresh roster dispatches', async () => {
    const hold = deferred<string>();
    let cookies = 0;
    const f = fixture(WorkspaceRole.AGENT, {
      initial: 'members',
      cookie: () => (++cookies === 2 ? hold.promise : 'fixture=only'),
    });
    await mount(f);
    await waitFor(() => expect(cookies).toBe(2));
    expect(rosterRequests(f)).toHaveLength(0);
    await act(async () => {
      setFocus(false);
      setFocus(true);
    });
    await screen.findByText(rosterName);
    await act(async () => hold.resolve('retired=fixture'));
    expect(rosterRequests(f)).toHaveLength(1);
  });
  it('real late403 from a retired same-auth opening clears the fresh roster and cache', async () => {
    const f = fixture(WorkspaceRole.AGENT, {
      initial: 'members',
      holdRoster: true,
      cookie: () => 'fixture=only',
    });
    await mount(f);
    await waitFor(() => expect(f.rosterReads()).toBe(1));
    await act(async () => {
      setFocus(false);
      setFocus(true);
    });
    await screen.findByText(rosterName);
    const late = Response.json({ secret: 'private body' }, { status: 403 });
    const decode = jest.spyOn(late, 'json');
    await act(async () => f.held.resolve(late));
    expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
    expect(decode).not.toHaveBeenCalled();
    expect(screen.queryByText(rosterName)).toBeNull();
    expect(
      f
        .queryClient()
        .getQueryCache()
        .findAll({ queryKey: ['workspace-member-management'] })
        .filter((q) => q.state.data !== undefined)
    ).toHaveLength(0);
  });
});
