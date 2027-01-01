import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { ThemeModeProvider, ToastProvider } from '@repo/ui';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { CHANNEL_CONNECTION_PATH } from '@/channelConnection/constants';
import { InboxChannelConnectRoute } from '@/channelConnection/inboxChannelConnectRoute';
import { ChannelConnectActionProvider } from '@/inbox/connectAction';
import { InboxScreen } from '@/inbox/inboxScreen';

import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
} from '../utils/shellTestProviders';

const mockPush = jest.fn();
const mockFetch = jest.fn(async () => {
  throw new Error('Unexpected synthetic API request');
});
const API_CLIENT = createApiClient('http://api.test', { fetch: mockFetch });

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: {
        user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' },
        session: { id: 'session-connect-action', userId: 'user-seller-1' },
      },
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: jest.fn(),
    })),
    signOut: jest.fn(),
  },
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
// The route wrapper is tested around the first-channel screen; the received inbox has its own suites.
jest.mock('@/inbox/inboxHome', () => ({
  InboxHome: () => jest.requireActual('@/inbox/inboxScreen').InboxScreen(),
}));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Sets the window width for the wide or narrow layout.
function setWindowWidth(width: number) {
  const size = { width, height: 900, scale: 1, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
}

// Builds the providers of the app shell for one render; the wrapper is created outside any component's render.
function createProviders() {
  const { storage } = createMemoryStorage();
  const ShellWrapper = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces: [ACME_WORKSPACE],
  });
  return function Providers({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
        <ToastProvider>
          <ApiClientProvider client={API_CLIENT}>
            <ShellWrapper>{children}</ShellWrapper>
          </ApiClientProvider>
        </ToastProvider>
      </ThemeModeProvider>
    );
  };
}

describe.each([
  ['wide', 1280],
  ['narrow', 393],
])('first-channel Connect seam (%s)', (_layout, width) => {
  beforeEach(() => {
    jest.clearAllMocks();
    setWindowWidth(width);
  });
  afterAll(() => setWindowWidth(393));
  afterEach(() => expect(mockFetch).not.toHaveBeenCalled());

  it('keeps the coming-soon message when no host is mounted', async () => {
    // The toast announces after a timer; run it here so it cannot fire after the environment is gone.
    jest.useFakeTimers();
    await render(<InboxScreen />, { wrapper: createProviders() });
    await fireEvent.press(screen.getByRole('button', { name: 'Connect WhatsApp' }));
    expect(await screen.findByText('Connecting WhatsApp is coming soon.')).toBeOnTheScreen();
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  it('hands the press of each channel to a mounted host instead of the coming-soon message', async () => {
    const action = jest.fn();
    await render(
      <ChannelConnectActionProvider action={action}>
        <InboxScreen />
      </ChannelConnectActionProvider>,
      { wrapper: createProviders() }
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Connect Instagram' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Connect Messenger' }));
    expect(action.mock.calls.map(([channel]) => channel.key)).toEqual(['instagram', 'messenger']);
    expect(screen.queryByText(/coming soon/)).toBeNull();
  });

  it('opens the channel-connection page from the Inbox route and starts nothing itself', async () => {
    await render(<InboxChannelConnectRoute />, { wrapper: createProviders() });
    await fireEvent.press(screen.getByRole('button', { name: 'Connect WhatsApp' }));
    expect(mockPush).toHaveBeenCalledWith(CHANNEL_CONNECTION_PATH);
    expect(screen.queryByText(/coming soon/)).toBeNull();
  });
});
