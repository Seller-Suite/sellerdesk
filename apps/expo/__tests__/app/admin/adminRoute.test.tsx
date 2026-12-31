import { useApiClient } from '@repo/api-client';
import { act, render, screen } from '@testing-library/react-native';

import AdminRoute from '@/app/admin/index';
import { authClient } from '@/lib/authClient';

const mockScreen = jest.fn();
jest.mock('@repo/auth', () => ({
  /** Records the props the route hands to the screen. */
  AdminUsersScreen: (props: unknown) => {
    const { Text } = jest.requireActual('react-native');
    mockScreen(props);
    return <Text>admin screen</Text>;
  },
}));
jest.mock('@repo/api-client', () => ({ useApiClient: jest.fn() }));
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: jest.fn() } }));

const refetch = jest.fn();
const clientA = { name: 'client-a' };
const clientB = { name: 'client-b' };

type SessionOverrides = {
  user?: Record<string, unknown>;
  session?: Record<string, unknown>;
  state?: Record<string, unknown>;
  empty?: boolean;
};

/** Supplies one synthetic better-auth session snapshot to the route. */
function setSession({ user, session, state, empty }: SessionOverrides = {}) {
  jest.mocked(authClient.useSession).mockReturnValue({
    data: empty
      ? null
      : {
          user: { id: 'u1', emailVerified: true, role: 'admin', ...user },
          session: { id: 's1', userId: 'u1', ...session },
        },
    isPending: false,
    isRefetching: false,
    error: null,
    refetch,
    ...state,
  } as unknown as ReturnType<typeof authClient.useSession>);
}

/** Returns the props of the most recent screen render. */
function lastProps() {
  return mockScreen.mock.calls.at(-1)?.[0] as {
    scope: { adminId: string; sessionId: string; clientRevision: number } | null;
    ready: boolean;
    onAccessLost: () => void;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useApiClient).mockReturnValue(clientA as unknown as ReturnType<typeof useApiClient>);
});

describe('AdminRoute', () => {
  it('hands a settled, coherent, verified administrator scope to the screen', async () => {
    setSession();
    await render(<AdminRoute />);

    expect(lastProps().scope).toEqual({ adminId: 'u1', sessionId: 's1', clientRevision: 0 });
    expect(lastProps().ready).toBe(true);
  });

  it.each([
    ['pending', { state: { isPending: true } }],
    ['refetching', { state: { isRefetching: true } }],
    ['errored', { state: { error: new Error('offline') } }],
  ] as const)('marks the screen not ready while the session is %s', async (_label, overrides) => {
    setSession(overrides);
    await render(<AdminRoute />);

    expect(lastProps().ready).toBe(false);
  });

  it.each([
    ['pending', { isPending: true }],
    ['refetching', { isRefetching: true }],
    ['errored', { error: new Error('offline') }],
  ] as const)('mounts no screen when %s and no session is known', async (_label, state) => {
    setSession({ empty: true, state });
    await render(<AdminRoute />);

    expect(mockScreen).not.toHaveBeenCalled();
    expect(screen.queryByText('admin screen')).toBeNull();
  });

  it('renders nothing for a settled absent session', async () => {
    setSession({ empty: true });
    await render(<AdminRoute />);

    expect(mockScreen).not.toHaveBeenCalled();
  });

  it.each([
    ['a session of another user', { session: { userId: 'u2' } }],
    ['an ordinary user', { user: { role: 'user' } }],
    ['an unknown role', { user: { role: 'superadmin' } }],
    ['a missing role', { user: { role: undefined } }],
    ['an unverified administrator', { user: { emailVerified: false } }],
    ['a missing session id', { session: { id: '' } }],
  ] as const)('grants no scope for %s', async (_label, overrides) => {
    setSession(overrides);
    await render(<AdminRoute />);

    expect(lastProps().scope).toBeNull();
  });

  it('moves to a new scope when the session or account is swapped, and denies after a revoked role', async () => {
    setSession();
    const view = await render(<AdminRoute />);
    const first = lastProps().scope;

    setSession({ session: { id: 's2' } });
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toEqual({ adminId: 'u1', sessionId: 's2', clientRevision: 0 });

    setSession({ user: { id: 'u9' }, session: { id: 's3', userId: 'u9' } });
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toEqual({ adminId: 'u9', sessionId: 's3', clientRevision: 0 });

    setSession({ user: { role: 'user' } });
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toBeNull();
    expect(first).toEqual({ adminId: 'u1', sessionId: 's1', clientRevision: 0 });
  });

  it('counts a swapped API client as a new revision', async () => {
    setSession();
    const view = await render(<AdminRoute />);

    jest
      .mocked(useApiClient)
      .mockReturnValue(clientB as unknown as ReturnType<typeof useApiClient>);
    await view.rerender(<AdminRoute />);

    expect(lastProps().scope?.clientRevision).toBe(1);
  });

  it('re-proves the session when the screen reports lost access', async () => {
    setSession();
    await render(<AdminRoute />);

    await act(async () => lastProps().onAccessLost());

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a refused scope refused through the session re-proof, until the session or account changes', async () => {
    setSession();
    const view = await render(<AdminRoute />);

    await act(async () => lastProps().onAccessLost());
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(lastProps().scope).toBeNull();

    setSession({ state: { isRefetching: true } });
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toBeNull();
    setSession();
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toBeNull();
    expect(lastProps().ready).toBe(true);

    setSession({ session: { id: 's2' } });
    await view.rerender(<AdminRoute />);
    expect(lastProps().scope).toEqual({ adminId: 'u1', sessionId: 's2', clientRevision: 0 });
  });
});
