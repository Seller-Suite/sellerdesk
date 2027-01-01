import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import RootLayout from '@/app/_layout';
import { authClient } from '@/lib/authClient';
import { isSessionSettled } from '@/shell/utils';

jest.mock('@/lib/authClient', () => {
  const readSession = jest.fn();
  return {
    authClient: {
      useSession: readSession,
      getCookie: jest.fn(),
      // The real root requires direct SDK atom authority in addition to the rendered hook.
      // Tests change both together, then rerender to observe the resulting host binding.
      $store: { atoms: { session: { get: () => readSession(), listen: () => () => undefined } } },
    },
  };
});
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

type Seen = { isSettled: boolean; sessionId: string | undefined };
const mockSeen: Seen[] = [];

jest.mock('@/workspaces/workspaceStack', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  const { useWorkspaceSelectionHost, useWorkspaceSelectionSettled } = jest.requireActual<
    typeof import('@/shell/workspaceSelectionHost')
  >('@/shell/workspaceSelectionHost');
  return {
    // Stands in for the stack and records what the root layout supplies to it and to the host.
    WorkspaceStack: function WorkspaceStackStandIn() {
      const host = useWorkspaceSelectionHost();
      const isSettled = useWorkspaceSelectionSettled();
      useEffect(() => {
        mockSeen.push({
          isSettled,
          sessionId: host?.sessionId,
        });
      }, [host, isSettled]);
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
    // These selection-authority tests exercise web without a native transport; mounted native proof is covered separately.
    jest.replaceProperty(Platform, 'OS', 'web');
    mockSeen.length = 0;
    refetch.mockClear();
  });

  afterEach(() => jest.restoreAllMocks());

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

  it('marks the host unsettled, hides private routes and moves session retry into the root cover', async () => {
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(session() as never);
    const view = await render(<RootLayout />);

    // A failed refresh keeps the last known session, as the root has always done.
    useSession.mockReturnValue(session({ error: new Error('offline') }) as never);
    await view.rerender(<RootLayout />);

    expect(mockSeen.at(-1)).toMatchObject({
      isSettled: false,
      sessionId: 'session-1',
    });
    const boundary = screen.getByTestId('root-session-route-boundary', {
      includeHiddenElements: true,
    });
    expect(boundary.props.accessibilityElementsHidden).toBe(true);
    expect(boundary.props.pointerEvents).toBe('none');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not check your session.');
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
