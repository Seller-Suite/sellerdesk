import InboxRoute from '@/app/(workspace)/inbox';
import { InboxScreen } from '@/inbox/inboxScreen';
import { ToastProvider } from '@repo/ui';
import { render, screen } from '@testing-library/react-native';
import { Dimensions } from 'react-native';

// The auth client wraps the ESM-only Better Auth SDK, which Jest does not transform; the route only re-exports the screen.
jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn(), signOut: jest.fn() },
}));

// The package's own jest mock supplies zero insets without a provider.
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);

// Wide window, so the route renders the desktop layout without the mobile masthead and its workspace needs.
const WIDE_WINDOW = { width: 1280, height: 900, scale: 1, fontScale: 1 };

describe('InboxRoute', () => {
  const originalWindow = Dimensions.get('window');
  const originalScreen = Dimensions.get('screen');

  beforeEach(() => {
    Dimensions.set({ window: WIDE_WINDOW, screen: WIDE_WINDOW });
  });

  afterAll(() => {
    Dimensions.set({ window: originalWindow, screen: originalScreen });
  });

  it('re-exports the inbox screen as the route of the inbox tab, with no screen logic of its own', () => {
    expect(InboxRoute).toBe(InboxScreen);
  });

  it('opens the first-time connect state when the route is rendered', async () => {
    await render(
      <ToastProvider>
        <InboxRoute />
      </ToastProvider>
    );

    expect(screen.getByTestId('inbox-screen')).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: 'Connect your first channel' })).toBeOnTheScreen();
  });
});
