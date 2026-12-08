import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef, useState, type PropsWithChildren } from 'react';
import { AppState, Platform } from 'react-native';

import { QUERY_STALE_TIME_MS } from './constants';
import { shouldRetryQuery } from './utils';

// Builds the one query client for an app session: bounded query retries, no mutation retries.
export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: shouldRetryQuery, staleTime: QUERY_STALE_TIME_MS },
    },
  });
}

// Tells TanStack Query when the native app is foregrounded so stale data refetches; web uses the page visibility default.
function useNativeFocusRefetch() {
  useEffect(() => {
    if (Platform.OS === 'web') return undefined;

    const subscription = AppState.addEventListener('change', (state) => {
      focusManager.setFocused(state === 'active');
    });

    return () => subscription.remove();
  }, []);
}

// Empties the cache when a signed-in user signs out or is replaced by another user; a first sign-in keeps the fetches already under way.
function useClearCacheOnUserChange(userId: string | undefined) {
  const queryClient = useQueryClient();
  const previousUserId = useRef(userId);

  useEffect(() => {
    if (previousUserId.current !== undefined && previousUserId.current !== userId) {
      queryClient.clear();
    }
    previousUserId.current = userId;
  }, [queryClient, userId]);
}

// Wires focus handling and per-user cache clearing to the client; renders nothing.
function QueryEnvironment({ userId }: { userId: string | undefined }) {
  useNativeFocusRefetch();
  useClearCacheOnUserChange(userId);
  return null;
}

type QueryProviderProps = PropsWithChildren<{ userId?: string }>;

// Provides the session's query client and the policies that keep it correct across focus and sign-out.
export function QueryProvider({ children, userId }: QueryProviderProps) {
  const [queryClient] = useState(createQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <QueryEnvironment userId={userId} />
      {children}
    </QueryClientProvider>
  );
}
