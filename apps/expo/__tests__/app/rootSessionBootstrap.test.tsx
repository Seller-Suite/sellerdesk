import type { ApiClient } from '@repo/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { UserRole, WorkspaceRole } from '@repo/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import RootLayout from '@/app/_layout';
import type { SessionAuthorityInput } from '@/auth/utils';

type TestSession = SessionAuthorityInput & { refetch: () => Promise<void> };
const USER_A = 'a1111111-1111-4111-8111-111111111111';
const USER_B = 'b2222222-2222-4222-8222-222222222222';
const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'TEST-ONLY workspace',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const mockRefetchA = jest.fn(async () => undefined);
const mockRefetchB = jest.fn(async () => undefined);
const mockGuestRefetch = jest.fn(async () => undefined);
const mockListeners = new Set<() => void>();
let mockSession: TestSession;
let mockHookSnapshot: TestSession | undefined;
type Probe = { client: ApiClient; queryClient: QueryClient; settled: boolean; localMarker: string };
const mockProbes = new Map<string, Probe>();
let mockAuthMounts = 0;
let mockPrivateMounts = 0;

function signedIn(
  userId = USER_A,
  sessionId = 'session-a',
  options: Partial<TestSession> = {},
  role: string = UserRole.USER,
  emailVerified = true
): TestSession {
  return {
    data: { user: { id: userId, role, emailVerified }, session: { id: sessionId, userId } },
    isPending: false,
    isRefetching: false,
    error: null,
    refetch: userId === USER_A ? mockRefetchA : mockRefetchB,
    ...options,
  };
}
function guest(options: Partial<TestSession> = {}): TestSession {
  return {
    data: null,
    isPending: false,
    isRefetching: false,
    error: null,
    refetch: mockGuestRefetch,
    ...options,
  };
}
function publish(next: TestSession) {
  mockSession = next;
  mockListeners.forEach((listener) => listener());
}
function mockSubscribe(listener: () => void) {
  mockListeners.add(listener);
  return () => {
    mockListeners.delete(listener);
  };
}

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => {
      const { useSyncExternalStore } = jest.requireActual('react');
      return useSyncExternalStore(mockSubscribe, () => mockHookSnapshot ?? mockSession);
    },
    $store: { atoms: { session: { get: () => mockSession, listen: mockSubscribe } } },
    getCookie: () => 'synthetic-session-cookie',
  },
}));
jest.mock('@/lib/apiUrl', () => ({ resolveApiUrl: () => 'https://api.example.test' }));
jest.mock('@/theme/themeModeStorage', () => ({
  themeModeStorage: { read: async () => null, write: async () => undefined },
}));
jest.mock('@/shell/workspaceSelectionStorage', () => ({
  workspaceSelectionStorage: { read: async () => null, write: async () => undefined },
}));
jest.mock('@expo-google-fonts/inter', () => ({
  Inter_400Regular: 1,
  Inter_600SemiBold: 2,
  Inter_700Bold: 3,
}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null] }));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => undefined),
  hideAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('@/theme/navigationTheme', () => ({ getNavigationTheme: () => ({}) }));

// The actual root, QueryProvider, ApiClientProvider, WorkspaceSelectionHostProvider and WorkspaceStack
// run here. Only the navigator's platform screen rendering is replaced with a synthetic probe.
jest.mock('expo-router', () => {
  const { Text, View, Pressable } = jest.requireActual('react-native');
  const { useEffect, useState } = jest.requireActual('react');
  const { useApiClient } = jest.requireActual('@repo/api-client');
  const { useQueryClient } = jest.requireActual('@tanstack/react-query');
  const { useWorkspaceSelectionSettled } = jest.requireActual('@/shell/workspaceSelectionHost');
  function Stack({ children }: PropsWithChildren) {
    return <>{children}</>;
  }
  Stack.Protected = function Protected({ children, guard }: PropsWithChildren<{ guard: boolean }>) {
    return guard ? <>{children}</> : null;
  };
  Stack.Screen = function Screen({ name }: { name: string }) {
    const client = useApiClient();
    const queryClient = useQueryClient();
    const settled = useWorkspaceSelectionSettled();
    const [localMarker, setLocalMarker] = useState('empty');
    useEffect(() => {
      if (name === '(auth)') mockAuthMounts += 1;
      if (name === '(workspace)') mockPrivateMounts += 1;
    }, [name]);
    useEffect(() => {
      mockProbes.set(name, { client, queryClient, settled, localMarker });
    }, [client, localMarker, name, queryClient, settled]);
    return (
      <View>
        <Text>{`screen:${name}`}</Text>
        <Text>{`${name}:marker:${localMarker}`}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`mark ${name}`}
          onPress={() => setLocalMarker('uncertain')}
        >
          <Text>Mark synthetic pending work</Text>
        </Pressable>
      </View>
    );
  };
  return {
    Stack,
    ThemeProvider: ({ children }: PropsWithChildren) => <>{children}</>,
  };
});

let fetchMock: jest.SpyInstance;
const responses = new Map<string, Promise<Response> | Response>();
function deferredResponse() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function request(client: ApiClient, label: string) {
  return client.api.workspaces.$get({}, { init: { headers: { 'X-Test-Root-Request': label } } });
}
function refusal() {
  return Response.json(
    { error: { code: 'unauthorized', message: 'TEST-ONLY private old body' } },
    { status: 401 }
  );
}
async function waitForWorkspace() {
  await waitFor(() => expect(screen.queryByTestId('workspace-check-loading')).toBeNull());
  expect(await screen.findByText('screen:(workspace)')).toBeVisible();
  return mockProbes.get('(workspace)')!;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  mockProbes.clear();
  responses.clear();
  mockAuthMounts = 0;
  mockPrivateMounts = 0;
  mockHookSnapshot = undefined;
  mockSession = signedIn();
  fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const label = new Headers(init?.headers).get('X-Test-Root-Request');
    if (label) {
      const response = responses.get(label);
      if (!response) throw new Error('Unexpected synthetic request');
      return response;
    }
    return Response.json({ workspaces: [WORKSPACE] });
  });
});
afterEach(async () => {
  await act(async () => {
    for (const { queryClient } of mockProbes.values()) queryClient.clear();
  });
  fetchMock.mockRestore();
});

describe('mounted root session bootstrap', () => {
  it.each([
    ['pending cached user', signedIn(USER_A, 'session-a', { isPending: true })],
    ['refetching cached user', signedIn(USER_A, 'session-a', { isRefetching: true })],
    ['missing session answer', signedIn(USER_A, 'session-a', { data: undefined })],
    ['failed cached user', signedIn(USER_A, 'session-a', { error: new Error('synthetic') })],
    [
      'incoherent subject',
      signedIn(USER_A, 'session-a', {
        data: { user: { id: USER_A }, session: { id: 'session-a', userId: USER_B } },
      }),
    ],
  ])('does not mount guest or private navigation for an initial %s', async (_label, session) => {
    mockSession = session;
    await render(<RootLayout />);
    expect(screen.queryByText('screen:(workspace)')).toBeNull();
    expect(screen.queryByText('screen:(auth)')).toBeNull();
    expect(screen.queryByText('screen:admin/index')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires the direct atom and hook to agree before mounting any private route', async () => {
    mockHookSnapshot = signedIn();
    mockSession = signedIn(USER_B, 'session-b');
    await render(<RootLayout />);
    expect(screen.queryByText('screen:(workspace)')).toBeNull();
    expect(screen.queryByText('screen:(auth)')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps same-auth state/client/query owner across pending, missing and failed refresh, hides private content and refuses event-time transport', async () => {
    await render(<RootLayout />);
    const original = await waitForWorkspace();
    await fireEvent.press(screen.getByRole('button', { name: 'mark (workspace)' }));
    await act(async () => {
      original.queryClient.setQueryData(['synthetic-uncertain-write'], { key: 'same-key' });
      publish(signedIn(USER_A, 'session-a', { isRefetching: true }));
      await expect(request(original.client, 'blocked')).rejects.toMatchObject({
        name: 'AbortError',
      });
    });
    expect(screen.queryByText('screen:(workspace)')).toBeNull();
    expect(screen.queryByText('screen:(auth)')).toBeNull();
    const hidden = screen.getByTestId('root-session-route-boundary', {
      includeHiddenElements: true,
    });
    expect(hidden.props.accessibilityElementsHidden).toBe(true);
    expect(hidden.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(hidden.props.pointerEvents).toBe('none');
    expect(mockProbes.get('(workspace)')?.settled).toBe(false);
    expect(original.queryClient.getQueryData(['synthetic-uncertain-write'])).toEqual({
      key: 'same-key',
    });
    await act(async () =>
      publish(
        signedIn(USER_A, 'session-a', { data: undefined, error: new Error('synthetic failure') })
      )
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
    expect(screen.queryByText('screen:(auth)')).toBeNull();
    await act(async () => publish(signedIn()));
    const recovered = await waitForWorkspace();
    expect(recovered.client).toBe(original.client);
    expect(recovered.queryClient).toBe(original.queryClient);
    expect(recovered.localMarker).toBe('uncertain');
    expect(mockPrivateMounts).toBe(1);
    expect(recovered.queryClient.getQueryData(['synthetic-uncertain-write'])).toEqual({
      key: 'same-key',
    });
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => new Headers(init?.headers).get('X-Test-Root-Request') === 'blocked'
      )
    ).toBe(false);
  });

  it('keeps a confirmed guest challenge mounted through pending/missing/error, then replaces it only on settled sign-in', async () => {
    mockSession = guest();
    await render(<RootLayout />);
    expect(screen.getByText('screen:(auth)')).toBeVisible();
    const original = mockProbes.get('(auth)')!;
    await fireEvent.press(screen.getByRole('button', { name: 'mark (auth)' }));
    await act(async () => publish(guest({ isRefetching: true, data: undefined })));
    expect(screen.getByText('(auth):marker:uncertain')).toBeVisible();
    await act(async () => publish(guest({ data: undefined, error: new Error('synthetic') })));
    expect(screen.getByText('(auth):marker:uncertain')).toBeVisible();
    await act(async () => publish(guest()));
    expect(mockAuthMounts).toBe(1);
    expect(mockProbes.get('(auth)')?.client).toBe(original.client);
    await act(async () => publish(signedIn()));
    const current = await waitForWorkspace();
    expect(current.client).not.toBe(original.client);
    expect(screen.queryByText('screen:(auth)')).toBeNull();
  });

  it('retires old clients and scopes across actual A→B→A even when React batches both events', async () => {
    await render(<RootLayout />);
    const original = await waitForWorkspace();
    await act(async () => {
      original.queryClient.setQueryData(['old-only'], 'secret');
      publish(signedIn(USER_B, 'session-b'));
      publish(signedIn());
      await expect(request(original.client, 'retired')).rejects.toMatchObject({
        name: 'AbortError',
      });
    });
    const current = await waitForWorkspace();
    expect(current.client).not.toBe(original.client);
    expect(current.queryClient).not.toBe(original.queryClient);
    expect(current.queryClient.getQueryData(['old-only'])).toBeUndefined();
    await waitFor(() => expect(original.queryClient.getQueryData(['old-only'])).toBeUndefined());
    await act(async () => current.queryClient.setQueryData(['current-only'], 'new scope'));
    expect(current.queryClient.getQueryData(['current-only'])).toBe('new scope');
  });

  it('never refreshes the replacement account for a genuine late old 401; current 401 still refreshes once', async () => {
    await render(<RootLayout />);
    const old = await waitForWorkspace();
    const slow = deferredResponse();
    responses.set('old', slow.promise);
    const inFlight = request(old.client, 'old');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => new Headers(init?.headers).get('X-Test-Root-Request') === 'old'
        )
      ).toBe(true)
    );
    await act(async () => publish(signedIn(USER_B, 'session-b')));
    const current = await waitForWorkspace();
    expect(current.client).not.toBe(old.client);
    slow.release(refusal());
    const oldResponse = await inFlight;
    expect(oldResponse.status).toBe(401);
    expect(await oldResponse.text()).toBe('');
    expect(mockRefetchA).not.toHaveBeenCalled();
    expect(mockRefetchB).not.toHaveBeenCalled();
    responses.set('current', refusal());
    const response = await request(current.client, 'current');
    expect(response.status).toBe(401);
    expect(mockRefetchB).toHaveBeenCalledTimes(1);
  });

  it('preserves the same client but never lets a previous refresh stretch recheck its recovered session', async () => {
    await render(<RootLayout />);
    const old = await waitForWorkspace();
    const slow = deferredResponse();
    responses.set('same-auth-old', slow.promise);
    const inFlight = request(old.client, 'same-auth-old');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => new Headers(init?.headers).get('X-Test-Root-Request') === 'same-auth-old'
        )
      ).toBe(true)
    );
    const readsBefore = fetchMock.mock.calls.filter(
      ([, init]) => !new Headers(init?.headers).get('X-Test-Root-Request')
    ).length;
    await act(async () => {
      publish(signedIn(USER_A, 'session-a', { isRefetching: true }));
      publish(signedIn());
    });
    const current = await waitForWorkspace();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([, init]) => !new Headers(init?.headers).get('X-Test-Root-Request')
        ).length
      ).toBeGreaterThan(readsBefore)
    );
    expect(current.client).toBe(old.client);
    expect(current.queryClient).toBe(old.queryClient);
    slow.release(refusal());
    const retired = await inFlight;
    expect(retired.status).toBe(401);
    expect(await retired.text()).toBe('');
    expect(mockRefetchA).not.toHaveBeenCalled();
    responses.set('same-auth-current', refusal());
    const fresh = await request(current.client, 'same-auth-current');
    expect(fresh.status).toBe(401);
    expect(mockRefetchA).toHaveBeenCalledTimes(1);
  });

  it('uses settled null, not transient missing data, to retire the signed-in provider and allow auth', async () => {
    await render(<RootLayout />);
    const old = await waitForWorkspace();
    await act(async () => publish(signedIn(USER_A, 'session-a', { data: null, isPending: true })));
    expect(screen.queryByText('screen:(auth)')).toBeNull();
    await act(async () => publish(guest()));
    expect(screen.getByText('screen:(auth)')).toBeVisible();
    expect(mockProbes.get('(auth)')?.queryClient).not.toBe(old.queryClient);
    await expect(request(old.client, 'retired')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('preserves the verified-admin policy and removes admin access on current proof demotion', async () => {
    mockSession = signedIn(USER_A, 'session-a', {}, UserRole.ADMIN, false);
    await render(<RootLayout />);
    await waitForWorkspace();
    expect(screen.queryByText('screen:admin/index')).toBeNull();
    await act(async () => publish(signedIn(USER_A, 'session-a', {}, UserRole.ADMIN, true)));
    expect(screen.getByText('screen:admin/index')).toBeVisible();
    await act(async () => publish(signedIn()));
    expect(screen.queryByText('screen:admin/index')).toBeNull();
  });
});
