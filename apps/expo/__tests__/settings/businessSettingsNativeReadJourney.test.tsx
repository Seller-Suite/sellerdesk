import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  permissionsForRole,
  WorkspaceRole,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import BusinessSettingsRoute from '@/app/(workspace)/business-settings';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityPort, ConnectivityReading } from '@/providers/types';
import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { createMemoryStorage } from '../utils/shellTestProviders';

const workspaceId = '00000000-0000-4000-8000-000000000031';
const memberId = '00000000-0000-4000-8000-000000000032';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000033';
const userId = 'private-synthetic-user';
const sessionId = 'private-synthetic-session';
const privateName = 'Synthetic Private Business Name';
const initialSession = () => ({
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
});
let mockSession = initialSession();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));
let mockFocused = true;
const mockFocusListeners = { focus: new Set<() => void>(), blur: new Set<() => void>() };
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener(event: 'focus' | 'blur', listener: () => void) {
    mockFocusListeners[event].add(listener);
    return () => mockFocusListeners[event].delete(listener);
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
function focus(next: boolean) {
  mockFocused = next;
  [...mockFocusListeners[next ? 'focus' : 'blur']].forEach((listener) => listener());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const online = { isConnected: true, isServiceReachable: true };
const offline = { isConnected: false, isServiceReachable: false };
let appListeners = new Set<(state: AppStateStatus) => void>();
function visibility(next: AppStateStatus) {
  AppState.currentState = next;
  [...appListeners].forEach((listener) => listener(next));
}
beforeEach(() => {
  mockSession = initialSession();
  mockFocused = true;
  mockFocusListeners.focus.clear();
  mockFocusListeners.blur.clear();
  jest.replaceProperty(Platform, 'OS', 'android');
  AppState.currentState = 'active';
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
});

function fixture({
  withPort = true,
  cookie,
  holdFirstResponse = false,
}: {
  withPort?: boolean;
  cookie?: () => string | Promise<string>;
  holdFirstResponse?: boolean;
} = {}) {
  const role = WorkspaceRole.OWNER;
  const permissions = permissionsForRole(role);
  const workspaces: WorkspaceListItem[] = [
    { id: workspaceId, name: 'Synthetic Business', timezone: 'Asia/Kolkata', role, permissions },
  ];
  workspaces.push({ ...workspaces[0]!, id: otherWorkspaceId, name: 'Other synthetic Business' });
  let network: ConnectivityReading = online;
  const networkListeners = new Set<(next: ConnectivityReading) => void>();
  const connectivity: ConnectivityPort = {
    fetch: async () => network,
    subscribe(listener) {
      networkListeners.add(listener);
      return () => {
        networkListeners.delete(listener);
      };
    },
  };
  const held = deferred<Response>();
  const get = () =>
    Response.json(
      businessSettingsResponseSchema.parse({
        settings: {
          workspaceId,
          name: privateName,
          timezone: 'Asia/Kolkata',
          category: 'Fashion',
          country: 'IN',
          currency: 'INR',
          description: null,
          websiteUrl: null,
          taxId: null,
          companyEmail: 'private@example.test',
          version: '2026-12-30T10:15:30.123Z',
          lockedFields: ['country', 'currency'],
          readiness: {
            orderCurrencySupported: true,
            taxIdProvided: false,
            companyEmailProvided: true,
          },
        },
        actorMemberId: memberId,
      })
    );
  let reads = 0;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'GET' || !String(input).endsWith('/business-settings'))
      throw new Error('Unexpected request in read-only native test');
    reads++;
    return holdFirstResponse && reads === 1 ? held.promise : get();
  });
  const client = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie: cookie ?? (() => 'session=synthetic') },
  });
  const root = createRootSessionProofFixture(() => mockSession);
  let cache: QueryClient | undefined;
  let select: ((id: string) => void) | undefined;
  function Host() {
    const queryClient = useQueryClient();
    const { selectWorkspace } = useWorkspaceContext();
    useLayoutEffect(() => {
      cache = queryClient;
      select = selectWorkspace;
    }, [queryClient, selectWorkspace]);
    return <BusinessSettingsRoute />;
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
    get,
    notifySession: root.notify,
    selectWorkspace: (id: string) => select?.(id),
    queries: () => cache?.getQueryCache().findAll({ queryKey: ['business-settings'] }) ?? [],
    network(next: ConnectivityReading) {
      network = next;
      [...networkListeners].forEach((listener) => listener(next));
    },
  };
}
function mount(f: ReturnType<typeof fixture>) {
  return render(<f.Host />, { wrapper: f.Wrapper });
}

describe('actual native Business settings read-only route with synthetic authority', () => {
  it('requires positive native proof and never includes actor identifiers in private query keys', async () => {
    const f = fixture();
    await mount(f);
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    expect(f.queries()).toHaveLength(1);
    const key = JSON.stringify(f.queries()[0]?.queryKey);
    for (const identifier of [
      workspaceId,
      memberId,
      userId,
      sessionId,
      'workspace.settings',
      privateName,
    ])
      expect(key).not.toContain(identifier);
    await act(async () => f.network(offline));
    expect(screen.queryByDisplayValue(privateName)).toBeNull();
    expect(f.queries()).toHaveLength(0);
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => f.network(online));
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(2);
  });
  it('never reads on native when the connectivity proof is absent', async () => {
    const f = fixture({ withPort: false });
    await mount(f);
    expect(screen.queryByDisplayValue(privateName)).toBeNull();
    expect(f.fetchMock).not.toHaveBeenCalled();
    expect(f.queries()).toHaveLength(0);
  });
  it('keeps an initially unfocused route closed and retires native background data', async () => {
    mockFocused = false;
    const f = fixture();
    await mount(f);
    expect(f.fetchMock).not.toHaveBeenCalled();
    await act(async () => focus(true));
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    await act(async () => visibility('background'));
    expect(screen.queryByDisplayValue(privateName)).toBeNull();
    expect(f.queries()).toHaveLength(0);
    await act(async () => visibility('active'));
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(2);
  });
  it('guards a native cookie await across same-act focus ABA', async () => {
    const old = deferred<string>();
    const cookie = jest.fn().mockReturnValueOnce(old.promise).mockReturnValue('session=new');
    const f = fixture({ cookie });
    await mount(f);
    await waitFor(() => expect(cookie).toHaveBeenCalledTimes(1));
    await act(async () => {
      focus(false);
      focus(true);
      old.resolve('session=old');
    });
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(f.fetchMock.mock.calls[0]?.[1]?.headers).get('cookie')).toBe('session=new');
  });
  it('guards a native cookie await across SDK atom session ABA before the hook commits', async () => {
    const old = deferred<string>();
    const cookie = jest.fn().mockReturnValueOnce(old.promise).mockReturnValue('session=new');
    const f = fixture({ cookie });
    await mount(f);
    await waitFor(() => expect(cookie).toHaveBeenCalledTimes(1));
    await act(async () => {
      mockSession = { ...initialSession(), isRefetching: true };
      f.notifySession();
      mockSession = initialSession();
      f.notifySession();
      old.resolve('session=old');
    });
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(f.fetchMock.mock.calls[0]?.[1]?.headers).get('cookie')).toBe('session=new');
  });
  it('guards the held native cookie across a real selection event ABA', async () => {
    const old = deferred<string>();
    const cookie = jest.fn().mockReturnValueOnce(old.promise).mockReturnValue('session=new');
    const f = fixture({ cookie });
    await mount(f);
    await waitFor(() => expect(cookie).toHaveBeenCalledTimes(1));
    await act(async () => {
      f.selectWorkspace(otherWorkspaceId);
      f.selectWorkspace(workspaceId);
      old.resolve('session=old');
    });
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
    expect(String(f.fetchMock.mock.calls[0]?.[0])).toContain(workspaceId);
    expect(new Headers(f.fetchMock.mock.calls[0]?.[1]?.headers).get('cookie')).toBe('session=new');
  });

  it('latches a genuine late refusal in the same authorization visit even after blur', async () => {
    const f = fixture({ holdFirstResponse: true });
    await mount(f);
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => focus(false));
    await act(async () =>
      f.held.resolve(
        Response.json({ error: { code: 'forbidden', message: 'PRIVATE REFUSAL' } }, { status: 403 })
      )
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have access/i);
    await act(async () => focus(true));
    expect(screen.queryByDisplayValue(privateName)).toBeNull();
    expect(screen.queryByText('PRIVATE REFUSAL')).toBeNull();
    expect(f.queries()).toHaveLength(0);
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
  });
});
