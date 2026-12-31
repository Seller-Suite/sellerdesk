import { render } from '@testing-library/react-native';

import RootLayout from '@/app/_layout';
import { authClient } from '@/lib/authClient';
import type { SelectionHostBinding } from '@/shell/types';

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

// The bindings the stack stand-in saw, one per commit, as the real stack would hand them to the workspace provider.
const mockSeenBindings: (SelectionHostBinding | null)[] = [];

jest.mock('@/workspaces/workspaceStack', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  const { useWorkspaceSelectionHost } = jest.requireActual<
    typeof import('@/shell/workspaceSelectionHost')
  >('@/shell/workspaceSelectionHost');
  return {
    // Stands in for the stack and records the host binding that the root layout supplies.
    WorkspaceStack: function WorkspaceStackStandIn() {
      const binding = useWorkspaceSelectionHost();
      useEffect(() => {
        mockSeenBindings.push(binding);
      }, [binding]);
      return null;
    },
  };
});

const refetch = jest.fn();

// A signed-in session whose user, session record and verification are settled.
function signedIn(sessionId: string, sessionUserId = 'user-seller-1') {
  return {
    data: {
      user: { id: 'user-seller-1', emailVerified: true },
      session: { id: sessionId, userId: sessionUserId },
    },
    error: null,
    isPending: false,
    isRefetching: false,
    refetch,
  };
}

describe('root layout host binding for the workspace selection', () => {
  beforeEach(() => {
    mockSeenBindings.length = 0;
  });

  it('hands the stack the coherent session id and one api client', async () => {
    jest.mocked(authClient.useSession).mockReturnValue(signedIn('session-1') as never);

    await render(<RootLayout />);

    const binding = mockSeenBindings.at(-1);
    expect(binding?.sessionId).toBe('session-1');
    expect(binding?.client).toBeDefined();
  });

  it('changes the binding when the same user gets a replaced session, and keeps the same client', async () => {
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(signedIn('session-1') as never);
    const view = await render(<RootLayout />);
    const first = mockSeenBindings.at(-1);

    useSession.mockReturnValue(signedIn('session-2') as never);
    await view.rerender(<RootLayout />);

    const second = mockSeenBindings.at(-1);
    expect(second?.sessionId).toBe('session-2');
    expect(second?.client).toBe(first?.client);
  });

  it('keeps the binding while the same session is merely re-fetched', async () => {
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(signedIn('session-1') as never);
    const view = await render(<RootLayout />);
    const first = mockSeenBindings.at(-1);

    useSession.mockReturnValue({ ...signedIn('session-1'), isRefetching: true } as never);
    await view.rerender(<RootLayout />);

    expect(mockSeenBindings.at(-1)).toBe(first);
  });

  it('offers no session id when the session belongs to another user than the signed-in one', async () => {
    jest
      .mocked(authClient.useSession)
      .mockReturnValue(signedIn('session-1', 'user-someone-else') as never);

    await render(<RootLayout />);

    expect(mockSeenBindings.at(-1)?.sessionId).toBeUndefined();
  });
});
