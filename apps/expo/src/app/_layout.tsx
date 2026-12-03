import { UserRole } from '@repo/contracts';
import { Button, Screen, Text } from '@repo/ui';
import { Platform } from 'react-native';

import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';
import { resolveApiUrl } from '@/lib/apiUrl';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';

export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <RootErrorScreen {...props} />;
}

export default function RootLayout() {
  const session = authClient.useSession();
  const [hasCheckedSession, setHasCheckedSession] = useState(false);
  const user = session.error ? undefined : session.data?.user;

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
