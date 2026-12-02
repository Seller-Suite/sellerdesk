import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';

import { resolveApiUrl } from '@/lib/apiUrl';
import { QueryProvider } from '@/providers/queryProvider';
import { RootErrorScreen } from '@/screens/rootError';

export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <RootErrorScreen {...props} />;
}

export default function RootLayout() {
  const [apiClient] = useState(() =>
    createApiClient(resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__))
  );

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
          <Stack.Screen name="index" options={{ title: 'SellerDesk' }} />
          <Stack.Screen name="auth" options={{ headerLargeTitle: false, title: 'Auth' }} />
        </Stack>
        <StatusBar style="auto" />
      </ApiClientProvider>
    </QueryProvider>
  );
}
