import '@/global.css';
import '@/theme/webThemeOverrides';

import { Wordmark } from '@repo/auth';
import { UserRole } from '@repo/contracts';
import { Button, LoadingScreen, Screen, Text, ThemeModeProvider, useThemeMode } from '@repo/ui';
import { Platform, View } from 'react-native';

import { Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { useFonts } from 'expo-font';
import { ThemeProvider, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { AuthShell } from '@/auth/authShell';
import { resolveRouteAccess } from '@/auth/utils';
import { authClient } from '@/lib/authClient';
import { recheckSession, registerSessionRefetch } from '@/lib/sessionRecheck';
import { reportError } from '@/observability/errorReporter';
import { resolveApiUrl } from '@/lib/apiUrl';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';
import { getNavigationTheme } from '@/theme/navigationTheme';
import { isSessionSettled, resolveCoherentSessionId } from '@/shell/utils';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { themeModeStorage } from '@/theme/themeModeStorage';
import { WorkspaceStack } from '@/workspaces/workspaceStack';

// The workspace group is the landing route once an authenticated session has a workspace.
export const unstable_settings = { anchor: '(workspace)' };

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

// Loads fonts, checks the session and gates the route groups; a session that gains workspace access lands on the inbox.
function RootLayoutContent() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  // A font failure still counts as ready so the app renders with system fallbacks.
  const areFontsReady = fontsLoaded || fontError !== null;
  const session = authClient.useSession();
  const refetchSession = session.refetch;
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

  // The api-client re-checks the session through this after a 401 response.
  useEffect(() => registerSessionRefetch(refetchSession), [refetchSession]);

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
      auth: {
        usesBrowserCookies: Platform.OS === 'web',
        getCookie: () => authClient.getCookie(),
        onUnauthorized: recheckSession,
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
        accessibilityLabel="Opening SellerSet"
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
    <QueryProvider userId={user?.id}>
      <ApiClientProvider client={apiClient}>
        <ThemeProvider value={getNavigationTheme(mode)}>
          <WorkspaceSelectionHostProvider
            client={apiClient}
            isSettled={isSessionSettled(session)}
            sessionId={resolveCoherentSessionId(session.data)}
          >
            <WorkspaceStack
              access={access}
              isSessionFailed={Boolean(session.error)}
              onRetrySession={refetchSession}
              userId={user?.id}
            />
          </WorkspaceSelectionHostProvider>
        </ThemeProvider>
        <ThemedStatusBar />
      </ApiClientProvider>
    </QueryProvider>
  );
}
