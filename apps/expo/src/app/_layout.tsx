import '@/global.css';

import { UserRole } from '@repo/contracts';
import { Button, Screen, Text } from '@repo/ui';
import { Platform } from 'react-native';

import { Inter_400Regular, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { useFonts } from 'expo-font';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { authClient } from '@/lib/authClient';
import { reportError } from '@/observability/errorReporter';
import { resolveApiUrl } from '@/lib/apiUrl';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';

// Keep the native splash visible until the Inter fonts are ready (expo-router otherwise auto-hides it).
void SplashScreen.preventAutoHideAsync();

export function ErrorBoundary(props: ErrorBoundaryProps) {
  // Reveal the app so a render failure is never hidden behind the native splash.
  useEffect(() => {
    void SplashScreen.hideAsync();
  }, []);

  return <RootErrorScreen {...props} />;
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_600SemiBold,
    Inter_700Bold,
  });
  // A font failure still counts as ready so the app renders with system fallbacks.
  const areFontsReady = fontsLoaded || fontError !== null;
  const session = authClient.useSession();
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const user = session.error ? undefined : session.data?.user;

  useEffect(() => {
    // Hide the native splash once fonts are settled.
    if (areFontsReady) void SplashScreen.hideAsync();
  }, [areFontsReady]);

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

  // Render nothing (the native splash stays up) until the fonts are settled.
  if (!areFontsReady) return null;

  if (!hasCheckedSession && (session.isPending || session.error)) {
    return (
      <Screen>
        <Text>
          {session.isPending ? 'Checking your session…' : 'Could not check your session.'}
        </Text>
        {session.error ? <Button label="Retry" onPress={() => session.refetch()} /> : null}
      </Screen>
    );
  }

  return (
    <QueryProvider>
      <ApiClientProvider client={apiClient}>
        <Stack
          screenOptions={{
            headerBackButtonDisplayMode: 'minimal',
            headerLargeTitle: true,
            headerShadowVisible: false,
          }}
        >
          <Stack.Protected guard={Boolean(user?.emailVerified)}>
            <Stack.Screen name="index" options={{ title: 'SellerDesk' }} />
          </Stack.Protected>
          <Stack.Protected
            guard={Boolean(user?.emailVerified && 'role' in user && user.role === UserRole.ADMIN)}
          >
            <Stack.Screen name="admin/index" options={{ title: 'Users' }} />
          </Stack.Protected>
          <Stack.Protected guard={!user?.emailVerified}>
            <Stack.Screen
              name="auth/index"
              options={{ headerLargeTitle: false, title: 'SellerDesk' }}
            />
          </Stack.Protected>
          <Stack.Screen name="reset-password/index" options={{ title: 'Reset password' }} />
        </Stack>
        <StatusBar style="auto" />
      </ApiClientProvider>
    </QueryProvider>
  );
}
