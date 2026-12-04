import '@/global.css';
import '@/theme/webThemeOverrides';

import { Wordmark } from '@repo/auth';
import { UserRole } from '@repo/contracts';
import { Button, LoadingScreen, Screen, Text, ThemeModeProvider, useThemeMode } from '@repo/ui';
import { Platform, View } from 'react-native';

import { Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { useFonts } from 'expo-font';
import { Stack, ThemeProvider, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { AuthShell } from '@/auth/authShell';
import { resolveRouteAccess } from '@/auth/utils';
import { authClient } from '@/lib/authClient';
import { reportError } from '@/observability/errorReporter';
import { resolveApiUrl } from '@/lib/apiUrl';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';
import { getNavigationTheme } from '@/theme/navigationTheme';
import { themeModeStorage } from '@/theme/themeModeStorage';

// The home page is where every signed-in session lands: sign-in, sign-up and email verification all end there.
export const unstable_settings = { anchor: 'home' };

// Keep the native splash visible until the initial route or retry screen is ready.
if (Platform.OS !== 'web') void SplashScreen.preventAutoHideAsync();

// Reveals the error screen when startup fails before the initial session check finishes.
export function ErrorBoundary(props: ErrorBoundaryProps) {
  useEffect(() => {
    if (Platform.OS !== 'web') void SplashScreen.hideAsync();
  }, []);

  return <RootErrorScreen {...props} />;
}

// Status bar icons follow the mode on screen, including a mode chosen with the in-app toggle.
function ThemedStatusBar() {
  const { mode } = useThemeMode();

  return <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />;
}

// Root layout: provides the light/dark mode to every screen, then renders the app content.
export default function RootLayout() {
  return (
    <ThemeModeProvider storage={themeModeStorage}>
      <RootLayoutContent />
    </ThemeModeProvider>
  );
}

// Loads fonts, checks the session and gates the route groups; a session that gains workspace access lands on the home page.
function RootLayoutContent() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  // A font failure still counts as ready so the app renders with system fallbacks.
  const areFontsReady = fontsLoaded || fontError !== null;
  const session = authClient.useSession();
  const { mode } = useThemeMode();
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const isStarting = !areFontsReady || (!hasCheckedSession && session.isPending);
  // A failed refresh keeps the last known session, so a network blip does not sign the user out.
  const user = session.data?.user;
  const access = resolveRouteAccess({
    hasSession: Boolean(user),
    emailVerified: Boolean(user?.emailVerified),
    isAdmin: Boolean(user && 'role' in user && user.role === UserRole.ADMIN),
  });

  useEffect(() => {
    // Wait until the navigator or the session retry screen has been committed.
    if (Platform.OS !== 'web' && !isStarting) void SplashScreen.hideAsync();
  }, [isStarting]);

  useEffect(() => {
    // Report a font loading failure; the app continues with system fonts.
    if (fontError) reportError(fontError, { source: 'fonts' });
  }, [fontError]);

  // A background session refresh must not remount a guest's auth flow.
  if (!hasCheckedSession && !session.isPending && !session.error) {
    setHasCheckedSession(true);
  }
  const [apiClient] = useState(() =>
    createApiClient(resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__), {
      fetch: async (input, init) => {
        if (Platform.OS === 'web') {
          return fetch(input, { ...init, credentials: 'include' });
        }

        const headers = new Headers(init?.headers);
        const cookie = await authClient.getCookie();
        if (cookie) headers.set('Cookie', cookie);
        return fetch(input, { ...init, headers, credentials: 'omit' });
      },
    })
  );

  // Web renders the shared loader under the auth header on first paint.
  if (isStarting && Platform.OS === 'web') {
    return (
      <AuthShell loading>
        <LoadingScreen />
      </AuthShell>
    );
  }

  // Native keeps this fallback behind the splash during initial startup.
  if (isStarting) {
    return (
      <View
        accessible
        accessibilityLabel="Opening SellerDesk"
        accessibilityRole="progressbar"
        className="flex-1 items-center justify-center bg-background"
      >
        <Wordmark />
      </View>
    );
  }

  if (!hasCheckedSession && session.error) {
    return (
      <Screen>
        <Text>Could not check your session.</Text>
        <Button label="Retry" onPress={() => session.refetch()} />
      </Screen>
    );
  }

  return (
    <QueryProvider>
      <ApiClientProvider client={apiClient}>
        <ThemeProvider value={getNavigationTheme(mode)}>
          <Stack
            screenOptions={{
              headerBackButtonDisplayMode: 'minimal',
              headerLargeTitle: true,
              headerShadowVisible: false,
            }}
          >
            <Stack.Protected guard={access.canUseWorkspace}>
              <Stack.Screen name="home" options={{ title: 'Home' }} />
              <Stack.Screen name="index" options={{ title: 'SellerDesk' }} />
              <Stack.Screen name="account-settings" options={{ title: 'Account settings' }} />
            </Stack.Protected>
            <Stack.Protected guard={access.canUseAdmin}>
              <Stack.Screen name="admin/index" options={{ title: 'Users' }} />
            </Stack.Protected>
            <Stack.Protected guard={access.canUseAuth}>
              <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            </Stack.Protected>
          </Stack>
        </ThemeProvider>
        <ThemedStatusBar />
      </ApiClientProvider>
    </QueryProvider>
  );
}
