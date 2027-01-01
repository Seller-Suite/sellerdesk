import { createInboxAuthorityFixture } from '../../utils/inboxAuthorityFixture';
import InboxRoute from '@/app/(workspace)/inbox';
import { InboxChannelConnectRoute } from '@/channelConnection/inboxChannelConnectRoute';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { createFakeInbox, setAppState, uuid } from '../../utils/fakeInboxServer';

const WORKSPACE_ID = uuid(7001);
const mockFake = createFakeInbox();
mockFake.workspaces.set(WORKSPACE_ID, []);

// The auth client wraps the ESM-only Better Auth SDK, which Jest does not transform; the route only re-exports the screen.
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: {
        user: { id: 'user-seller-1' },
        session: { id: 'session-1', userId: 'user-seller-1' },
      },
      isPending: false,
      isRefetching: false,
      error: null,
    }),
    signOut: jest.fn(),
  },
}));
const mockAuthority = createInboxAuthorityFixture({
  readSession: () => jest.requireMock('@/lib/authClient').authClient.useSession(),
  readWorkspace: () => jest.requireMock('@/shell/workspaceContext').useWorkspaceContext(),
  readClient: () => jest.requireMock('@repo/api-client').useApiClient(),
});
jest.mock('@/auth/rootSessionDispatch', () => ({
  useRootSessionDispatch: () => mockAuthority.root(),
}));
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockAuthority.connection,
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    isSelectionReady: true,
    selectionProof: mockAuthority.selectionProof,
    selectedWorkspace: {
      id: '00000000-0000-4000-8000-000000007001',
      timezone: 'Asia/Kolkata',
      permissions: ['inbox.read', 'inbox.reply'],
    },
  }),
}));
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockFake.client,
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useNavigation: () => mockAuthority.navigation,
}));

// The package's own jest mock supplies zero insets without a provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Wide window, so the route renders the desktop layout without the mobile masthead and its workspace needs.
const WIDE_WINDOW = { width: 1280, height: 900, scale: 1, fontScale: 1 };

// Gives the route a theme, toasts and a query cache, as the app shell does.
function Providers({ children }: PropsWithChildren) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  useEffect(() => () => client.clear(), [client]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <ToastProvider>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </ToastProvider>
    </ThemeModeProvider>
  );
}

describe('InboxRoute', () => {
  const originalWindow = Dimensions.get('window');
  const originalScreen = Dimensions.get('screen');

  beforeEach(() => {
    Dimensions.set({ window: WIDE_WINDOW, screen: WIDE_WINDOW });
    // The real native Inbox now requires a positive foreground/connectivity proof.
    setAppState('active');
    onlineManager.setOnline(true);
    mockPush.mockClear();
  });

  afterAll(() => {
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });

  it('re-exports the channel-aware inbox home as the route of the inbox tab, with no screen logic of its own', () => {
    expect(InboxRoute).toBe(InboxChannelConnectRoute);
  });

  it('opens the first-time connect state when the workspace has no conversations', async () => {
    await render(<InboxRoute />, { wrapper: Providers });

    expect(await screen.findByTestId('inbox-screen')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Connect your first channel' })).toBeOnTheScreen();
  });

  it('opens the read-only channel readiness page without starting a connection', async () => {
    await render(<InboxRoute />, { wrapper: Providers });
    await fireEvent.press(await screen.findByRole('button', { name: 'Connect WhatsApp' }));
    expect(mockPush).toHaveBeenCalledWith('/channels');
  });
});
