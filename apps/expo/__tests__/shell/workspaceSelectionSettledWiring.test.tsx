import { render } from '@testing-library/react-native';

import RootLayout from '@/app/_layout';
import { authClient } from '@/lib/authClient';
import { isSessionSettled } from '@/shell/utils';

jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn(), getCookie: jest.fn() },
}));
jest.mock('@expo-google-fonts/inter', () => ({
  Inter_400Regular: 1,
  Inter_600SemiBold: 2,
  Inter_700Bold: 3,
}));
jest.mock('expo-font', () => ({
  ...jest.requireActual<object>('expo-font'),
  useFonts: jest.fn(() => [true, null]),
}));
jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(),
  hideAsync: jest.fn(),
}));

type Seen = { isSettled: boolean; sessionId: string | undefined; isSessionFailed?: boolean };
const mockSeen: Seen[] = [];
let mockLastRetry: (() => void) | undefined;

jest.mock('@/workspaces/workspaceStack', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  const { useWorkspaceSelectionHost, useWorkspaceSelectionSettled } = jest.requireActual<
    typeof import('@/shell/workspaceSelectionHost')
  >('@/shell/workspaceSelectionHost');
  return {
    // Stands in for the stack and records what the root layout supplies to it and to the host.
    WorkspaceStack: function WorkspaceStackStandIn(props: {
      isSessionFailed?: boolean;
      onRetrySession?: () => void;
    }) {
      const host = useWorkspaceSelectionHost();
      const isSettled = useWorkspaceSelectionSettled();
      mockLastRetry = props.onRetrySession;
      useEffect(() => {
        mockSeen.push({
          isSettled,
          sessionId: host?.sessionId,
          isSessionFailed: props.isSessionFailed,
        });
      }, [host, isSettled, props.isSessionFailed]);
      return null;
    },
  };
});

const refetch = jest.fn();

/** A signed-in session; any of the flags can be set to put it in doubt. */
function session(flags: { isPending?: boolean; isRefetching?: boolean; error?: unknown } = {}) {
  return {
    data: {
      user: { id: 'user-seller-1', emailVerified: true },
      session: { id: 'session-1', userId: 'user-seller-1' },
    },
    error: null,
    isPending: false,
    isRefetching: false,
    refetch,
    ...flags,
  };
}

describe('isSessionSettled', () => {
  it.each([
    ['answered', {}, true],
    ['loading', { isPending: true }, false],
    ['refreshing', { isRefetching: true }, false],
    ['failed', { error: new Error('offline') }, false],
  ])('treats a session that is %s correctly', (_label, flags, expected) => {
    expect(isSessionSettled(flags)).toBe(expected);
  });
});

describe('root layout settled channel for the workspace list and selection', () => {
  beforeEach(() => {
    mockSeen.length = 0;
    mockLastRetry = undefined;
    refetch.mockClear();
  });

  it('marks the host settled for an answered session', async () => {
    jest.mocked(authClient.useSession).mockReturnValue(session() as never);

    await render(<RootLayout />);

    expect(mockSeen.at(-1)).toMatchObject({ isSettled: true, sessionId: 'session-1' });
  });

  it('retires settledness while the same session refreshes, without changing the session id, and restores it after', async () => {
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(session() as never);
    const view = await render(<RootLayout />);

    useSession.mockReturnValue(session({ isRefetching: true }) as never);
    await view.rerender(<RootLayout />);
    expect(mockSeen.at(-1)).toMatchObject({ isSettled: false, sessionId: 'session-1' });

    useSession.mockReturnValue(session() as never);
    await view.rerender(<RootLayout />);
    expect(mockSeen.at(-1)).toMatchObject({ isSettled: true, sessionId: 'session-1' });
  });

  it('marks the host unsettled and tells the stack the session failed when a later refresh errors, and wires the retry to a session re-read', async () => {
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(session() as never);
    const view = await render(<RootLayout />);

    // A failed refresh keeps the last known session, as the root has always done.
    useSession.mockReturnValue(session({ error: new Error('offline') }) as never);
    await view.rerender(<RootLayout />);

    expect(mockSeen.at(-1)).toMatchObject({
      isSettled: false,
      sessionId: 'session-1',
      isSessionFailed: true,
    });
    mockLastRetry?.();
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
