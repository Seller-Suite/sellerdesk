import { ApiClientProvider, createApiClient } from '@repo/api-client';

import { InboxScreen } from '@/inbox/inboxScreen';
import { ThemeModeProvider, ToastProvider, type ThemeModeStorage } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
} from '../utils/shellTestProviders';

// Window widths for the two layouts: the wide one is the desktop layout, the narrow one the mobile masthead.
// The layout switches at the lg breakpoint of the theme (1024).
const WIDE_WIDTH = 1280;
const NARROW_WIDTH = 393;
const LG_BREAKPOINT_WIDTH = 1024;

const mockFetch = jest.fn(async () => {
  throw new Error('Unexpected synthetic API request');
});
const API_CLIENT = createApiClient('http://api.test', { fetch: mockFetch });

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: {
        user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' },
        session: { id: 'session-inbox-test', userId: 'user-seller-1' },
      },
      isPending: false,
      isRefetching: false,
      error: null,
      refetch: jest.fn(),
    })),
    signOut: jest.fn(),
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

// The package's own jest mock supplies zero insets without a provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Sets the window width that useIsWideLayout reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Renders the inbox screen under the providers of the app shell: theme, toasts, the business list and the query cache.
async function renderInboxScreen(width: number) {
  setWindowWidth(width);
  const { storage } = createMemoryStorage();
  const themeStorage: ThemeModeStorage = { read: () => 'light', write: jest.fn() };
  const ShellWrapper = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces: [ACME_WORKSPACE],
  });

  // Wraps the screen with the same provider order the app uses.
  function InboxProviders({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={themeStorage}>
        <ToastProvider>
          <ApiClientProvider client={API_CLIENT}>
            <ShellWrapper>{children}</ShellWrapper>
          </ApiClientProvider>
        </ToastProvider>
      </ThemeModeProvider>
    );
  }

  await render(<InboxScreen />, { wrapper: InboxProviders });
}

describe('InboxScreen', () => {
  beforeEach(() => jest.clearAllMocks());

  afterEach(() => {
    expect(mockFetch).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
  afterAll(() => setWindowWidth(NARROW_WIDTH));

  it('leaves out the masthead and the Inbox heading on wide screens, where the global header sits instead', async () => {
    await renderInboxScreen(WIDE_WIDTH);

    expect(screen.queryByTestId('shell-header')).toBeNull();
    expect(screen.queryByRole('header', { name: 'Inbox' })).toBeNull();
    expect(screen.queryByText('All your customer conversations')).toBeNull();
    expect(screen.getByRole('header', { name: 'Connect your first channel' })).toBeOnTheScreen();
  });

  it('shows the masthead, the Inbox heading and its subtitle on narrow screens', async () => {
    await renderInboxScreen(NARROW_WIDTH);

    expect(screen.getByTestId('shell-header')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Inbox' })).toBeOnTheScreen();
    expect(screen.getByText('All your customer conversations')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Connect your first channel' })).toBeOnTheScreen();
  });

  it.each([
    [393, 24],
    [767, 24],
    [768, 32],
    [1023, 32],
    [1024, 32],
  ])('uses the standard connection heading at %ipx', async (width, fontSize) => {
    await renderInboxScreen(width);
    expect(screen.getByText('Connect your first channel')).toHaveStyle({ fontSize });
    expect(screen.getByText('Bring your customer messages into one inbox.')).toHaveStyle({
      fontSize: 14,
    });
  });

  it.each([NARROW_WIDTH, 768, LG_BREAKPOINT_WIDTH - 1])(
    'opens workspace actions directly from the header at %ipx',
    async (width) => {
      await renderInboxScreen(width);
      expect(screen.queryByText('SellerSet')).toBeNull();
      await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
      expect(await screen.findByRole('menuitem', { name: 'Create business' })).toBeOnTheScreen();
    }
  );

  it('keeps the narrow masthead just below the lg breakpoint of 1024', async () => {
    await renderInboxScreen(LG_BREAKPOINT_WIDTH - 1);

    expect(screen.getByTestId('shell-header')).toBeOnTheScreen();
  });

  it('switches to the wide layout at the lg breakpoint of 1024', async () => {
    await renderInboxScreen(LG_BREAKPOINT_WIDTH);

    expect(screen.queryByTestId('shell-header')).toBeNull();
  });

  it.each([
    { layout: 'wide', width: WIDE_WIDTH },
    { layout: 'narrow', width: NARROW_WIDTH },
  ])(
    'says that connecting WhatsApp is coming soon when its Connect button is pressed ($layout)',
    async ({ width }) => {
      // The toast queues a VoiceOver announcement on iOS with a fallback timer that outlives the test, so fake timers keep it from firing late.
      jest.useFakeTimers();
      await renderInboxScreen(width);

      await fireEvent.press(screen.getByRole('button', { name: 'Connect WhatsApp' }));

      expect(await screen.findByText('Connecting WhatsApp is coming soon.')).toBeOnTheScreen();
    }
  );
});
