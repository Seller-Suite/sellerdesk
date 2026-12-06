import { Text, ThemeModeProvider } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import * as SplashScreen from 'expo-splash-screen';
import { Platform } from 'react-native';

import RootLayout from '@/app/_layout';
import { AuthShell } from '@/auth/authShell';
import { authClient } from '@/lib/authClient';

jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn() },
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

it('keeps the shared header and theme toggle visible on a loaded auth page', async () => {
  await render(
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <AuthShell>
        <Text>Sign-in content</Text>
      </AuthShell>
    </ThemeModeProvider>
  );

  expect(screen.getAllByTestId('auth-brand-header')).toHaveLength(1);
  expect(screen.getByText('Sign-in content')).toBeOnTheScreen();
  await fireEvent.press(await screen.findByRole('button', { name: 'Switch to dark theme' }));
  expect(await screen.findByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
});

describe('session startup', () => {
  it('renders the generic loader under one shared header on web', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    jest.mocked(authClient.useSession).mockReturnValue({
      data: null,
      error: null,
      isPending: true,
      isRefetching: false,
      refetch: jest.fn(),
    });

    try {
      await render(<RootLayout />);

      expect(screen.getAllByTestId('auth-brand-header')).toHaveLength(1);
      expect(
        screen.getByRole('progressbar', { name: 'Loading. Please wait a moment.' })
      ).toBeOnTheScreen();
      expect(screen.getByText('Loading…')).toBeOnTheScreen();
    } finally {
      platform.restore();
    }
  });

  it('keeps the native splash visible until the initial session failure can be shown', async () => {
    const refetch = jest.fn();
    const session = { data: null, error: null, isPending: true, isRefetching: false, refetch };
    const useSession = jest.mocked(authClient.useSession);
    useSession.mockReturnValue(session);

    const { rerender } = await render(<RootLayout />);

    expect(screen.getByRole('progressbar', { name: 'Opening SellerDesk' })).toBeOnTheScreen();
    expect(screen.getByText('SellerDesk')).toBeOnTheScreen();
    expect(SplashScreen.hideAsync).not.toHaveBeenCalled();

    useSession.mockReturnValue({
      ...session,
      error: {
        name: 'BetterFetchError',
        message: 'Offline',
        status: 503,
        statusText: 'Service Unavailable',
        error: null,
      },
      isPending: false,
    });
    await rerender(<RootLayout />);

    expect(screen.getByText('Could not check your session.')).toBeOnTheScreen();
    expect(SplashScreen.hideAsync).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
